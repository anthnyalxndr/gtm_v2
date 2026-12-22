import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { RawSession } from '../src/report/parse-records'
import { parseScenario, resolveScenario, runnableFromEnv } from '../src/scenario/schema'
import type { RawRecord } from '../src/session/debug-queue'
import { runSession, type RunOptions } from '../src/session/run-session'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

// A page written to defeat the recorder, with no container, so these need Chromium and no
// authorization code. What each attack can and cannot do is the statement in AGENTS.md under
// "What a hostile page can do to the record stream"; these tests pin it.
const enabled = existsSync(chromium.executablePath())

const isConsentUpdate = (r: RawRecord) =>
  r.messageType === 'CONSENT_STATE' && r.command === 'update'
const eventNames = (raw: RawSession) => raw.records.map((r) => r.key?.eventName ?? r.messageType)

describe.skipIf(!enabled)('a hostile page (needs Chromium from `pnpm browsers`)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite()
  })
  afterAll(() => site.close())

  const run = (attack: string, opts: RunOptions & { startUrl?: string } = {}) =>
    runSession(
      runnableFromEnv(
        resolveScenario(
          parseScenario({
            name: 'hostile',
            startUrl: opts.startUrl ?? `${site.baseUrl}/hostile.html?attack=${attack}`,
            container: { id: 'GTM-FIXTURE', environment: 2, authCodeEnv: 'UNUSED_CODE' },
            settleMs: 200,
          }),
          { UNUSED_CODE: 'unused-code' },
          fileURLToPath(new URL('.', import.meta.url)),
        ),
      ),
      opts,
    )

  it.concurrent(
    'cannot forge a record through Playwright’s binding controller',
    async () => {
      let waited: string | undefined
      const raw = await run('none', {
        afterLoad: async (page, ctx) => {
          // The consumer's harm: a wait for a consent update that a forged record would end.
          waited = await ctx
            .waitForRecord(isConsentUpdate, () => page.click('#forge-controller'), 1500)
            .then(
              () => 'resolved',
              (err: Error) => err.message,
            )
        },
      })
      expect(waited).toBe('GTM reported no matching record within 1500ms of the action starting')
      expect(raw.records.filter((r) => r.forged)).toEqual([])
      expect(eventNames(raw)).toEqual(['after_attack', 'in_frame'])
    },
    60_000,
  )

  it.concurrent(
    'cannot drop records by replacing the controller’s callBinding',
    async () => {
      const raw = await run('controller-drop')
      expect(eventNames(raw)).toEqual(['after_attack', 'in_frame'])
      // The child frame's world was made for its new document, so nothing is reported as late.
      expect(raw.errors).toEqual([expect.stringContaining('never requested container GTM-FIXTURE')])
      expect(raw.dataLayer.map((p) => p.value)).toEqual([{ event: 'after_attack' }])
    },
    60_000,
  )

  it.concurrent(
    'cannot drop or alter records by replacing the builtins a main-world hook would use',
    async () => {
      const startedAt = Date.now()
      const raw = await run('builtins')
      expect(raw.records).toEqual([
        {
          messageType: 'EVENT_STARTED',
          key: { publicId: 'GTM-FIXTURE', groupId: '1', eventId: 1, eventName: 'after_attack' },
          capturedAt: expect.any(Number),
          pageUrl: `${site.baseUrl}/hostile.html?attack=builtins`,
          pageTitle: 'Fixture that attacks the record channel',
        },
        expect.objectContaining({ key: expect.objectContaining({ eventName: 'in_frame' }) }),
      ])
      expect(raw.records[0]!.capturedAt).toBeGreaterThanOrEqual(startedAt)
      expect(raw.dataLayer.map((p) => p.value)).toEqual([{ event: 'after_attack' }])
    },
    60_000,
  )

  it.concurrent(
    'cannot drop records by freezing the in-page arrays or poisoning property descriptors',
    async () => {
      const raw = await run('in-page-copy')
      expect(eventNames(raw)).toEqual(['after_attack', 'in_frame'])
      expect(raw.dataLayer.map((p) => p.value)).toEqual([{ event: 'after_attack' }])
    },
    60_000,
  )

  it.concurrent.each(['touch', 'popups'])(
    'keeps a same-origin frame’s records when its initial about:blank is touched first (%s)',
    async (trigger) => {
      const raw = await run('none', {
        startUrl: `${site.baseUrl}/swap.html?trigger=${trigger}`,
        afterLoad: async (page) => {
          const child = page.frame({ url: /frame-records\.html$/ })
          await child?.evaluate(() => {
            const w = window as unknown as Record<string, { push: (r: unknown) => void }>
            w['google.tagmanager.debugui2.queue']!.push({
              messageType: 'EVENT_STARTED',
              key: { publicId: 'GTM-FIXTURE', groupId: '9', eventId: 2, eventName: 'later' },
            })
          })
        },
      })
      expect(eventNames(raw)).toEqual(['in_frame', 'later'])
      expect(raw.errors).toEqual([expect.stringContaining('never requested container GTM-FIXTURE')])
    },
    60_000,
  )

  it.concurrent(
    'copies records and pushes as JSON.stringify did before the channel moved',
    async () => {
      let expected: unknown
      const raw = await run('none', {
        afterLoad: async (page) => {
          expected = await page.evaluate(() => {
            const value = {
              event: 'shapes',
              when: new Date(0),
              fn() {},
              nan: Number.NaN,
              gone: undefined,
              holes: [1, , 3], // eslint-disable-line no-sparse-arrays
              nested: { deep: [{ x: 'y' }] },
              boxed: [new String('ab'), new Number(3), new Boolean(false)],
            }
            const cyclic: Record<string, unknown> = { event: 'cyclic' }
            cyclic.self = cyclic
            const w = window as unknown as {
              dataLayer: unknown[]
              'google.tagmanager.debugui2.queue': { push: (r: unknown) => void }
            }
            w.dataLayer.push(value, cyclic)
            w['google.tagmanager.debugui2.queue'].push(cyclic)
            return JSON.parse(
              JSON.stringify(value, (_k, x) => (typeof x === 'function' ? '[fn]' : x)),
            )
          })
        },
      })
      expect(raw.dataLayer.map((p) => p.value)).toEqual([{ event: 'after_attack' }, expected])
      expect(raw.records.at(-1)).toMatchObject({ messageType: 'undefined', unserialisable: true })
    },
    60_000,
  )

  it.concurrent(
    'keeps a record whose copy runs a getter that pushes another one',
    async () => {
      const raw = await run('none', {
        afterLoad: async (page) => {
          await page.evaluate(() => {
            const queue = (
              window as unknown as {
                'google.tagmanager.debugui2.queue': { push: (r: unknown) => void }
              }
            )['google.tagmanager.debugui2.queue']
            queue.push({
              messageType: 'EVENT_STARTED',
              key: { eventName: 'outer' },
              get extra() {
                queue.push({ messageType: 'EVENT_STARTED', key: { eventName: 'inner' } })
                return 1
              },
            })
          })
        },
      })
      // The push made during the copy is queued first, so it comes first.
      expect(eventNames(raw).filter((n) => n === 'inner' || n === 'outer')).toEqual([
        'inner',
        'outer',
      ])
    },
    60_000,
  )

  it.concurrent(
    'is not held up by a record it cannot copy when the page cancels every timer',
    async () => {
      let waited: string | undefined
      const raw = await run('none', {
        afterLoad: async (page, ctx) => {
          waited = await ctx
            .waitForRecord(
              (r) => r.key?.eventName === 'after_cancel',
              () =>
                page.evaluate(() => {
                  const queue = (
                    window as unknown as {
                      'google.tagmanager.debugui2.queue': { push: (r: unknown) => void }
                    }
                  )['google.tagmanager.debugui2.queue']
                  const cyclic: Record<string, unknown> = { messageType: 'CYCLIC' }
                  cyclic.self = cyclic
                  queue.push(cyclic)
                  for (let id = 0; id < 100_000; id++) clearTimeout(id)
                  queue.push({ messageType: 'EVENT_STARTED', key: { eventName: 'after_cancel' } })
                }),
              1500,
            )
            .then(
              () => 'resolved',
              (err: Error) => err.message,
            )
        },
      })
      expect(waited).toBe('resolved')
      expect(raw.records).toContainEqual(
        expect.objectContaining({ messageType: 'CYCLIC', unserialisable: true }),
      )
    },
    60_000,
  )

  it.concurrent(
    'keeps every record when a getter fires a pagehide of its own during a retried copy',
    async () => {
      const raw = await run('none', {
        afterLoad: async (page) => {
          await page.evaluate(async () => {
            const queue = (
              window as unknown as {
                'google.tagmanager.debugui2.queue': { push: (r: unknown) => void }
              }
            )['google.tagmanager.debugui2.queue']
            let calls = 0
            queue.push({
              messageType: 'EVENT_STARTED',
              key: { eventName: 'outer' },
              get extra() {
                calls++
                // Looks like a stack overflow, so the copy is tried again later.
                if (calls === 1) throw Object.create(RangeError.prototype)
                // During that retry, a pagehide of the page's own making.
                if (calls === 2) window.dispatchEvent(new Event('pagehide'))
                return 1
              },
            })
            queue.push({ messageType: 'EVENT_STARTED', key: { eventName: 'next' } })
            await new Promise((resolve) => setTimeout(resolve, 50))
            queue.push({ messageType: 'EVENT_STARTED', key: { eventName: 'later' } })
          })
        },
      })
      expect(eventNames(raw).filter((n) => ['outer', 'next', 'later'].includes(n))).toEqual([
        'outer',
        'next',
        'later',
      ])
    },
    60_000,
  )

  it.concurrent(
    'keeps records pushed close to the stack limit, in order and with their own capture time',
    async () => {
      // d is how many frames above the deepest one the push was made from. A push that threw in the
      // page never reached the queue, as it would not have reached GTM's own either.
      let outcome: Record<number, 'pushed' | 'threw'> = {}
      const raw = await run('none', {
        afterLoad: async (page) => {
          outcome = await page.evaluate(() => {
            const queue = (
              window as unknown as {
                'google.tagmanager.debugui2.queue': { push: (r: unknown) => void }
              }
            )['google.tagmanager.debugui2.queue']
            const out: Record<number, 'pushed' | 'threw'> = {}
            let bottom = -1
            const dive = (n: number): void => {
              try {
                dive(n + 1)
              } catch {
                if (bottom < 0) bottom = n
              }
              const d = bottom - n
              if (d >= 300) return
              try {
                queue.push({ messageType: 'EVENT_STARTED', key: { eventName: `deep_${d}` } })
                out[d] = 'pushed'
              } catch {
                out[d] = 'threw'
              }
            }
            dive(0)
            return out
          })
        },
      })
      const deep = raw.records.filter((r) => String(r.key?.eventName).startsWith('deep_'))
      const arrived = deep.map((r) => Number(String(r.key!.eventName).slice('deep_'.length)))
      const lost = Object.entries(outcome)
        .filter(([d, o]) => o === 'pushed' && !arrived.includes(Number(d)))
        .map(([d]) => Number(d))
      // Every push that returned to the page arrives. One made with too little stack for the hook
      // to queue it normally takes a spare entry. Before the retry, dozens up to 40 frames up were
      // lost, and before the spare entries, the deepest one could be.
      expect(lost).toEqual([])
      expect(arrived.length).toBeGreaterThan(290)
      // The deepest push came first, and a retried or rescued one keeps its place, and a time no
      // later than its own.
      expect(arrived).toEqual([...arrived].sort((a, b) => a - b))
      const times = deep.map((r) => r.capturedAt)
      expect(times).toEqual([...times].sort((a, b) => a - b))
    },
    60_000,
  )

  it.concurrent(
    'can still push a record into the debug queue itself, as GTM does (documented limit)',
    async () => {
      let waited: RawRecord | undefined
      const raw = await run('none', {
        afterLoad: async (page, ctx) => {
          waited = await ctx.waitForRecord(isConsentUpdate, () => page.click('#forge-queue'), 5000)
        },
      })
      // The queue is a main-world global that GTM's own build must be able to push to, so a
      // record the page pushes there is recorded as if GTM had pushed it, and ends the wait.
      expect(waited).toMatchObject({
        messageType: 'CONSENT_STATE',
        command: 'update',
        forged: true,
      })
      expect(raw.records.filter((r) => r.forged)).toHaveLength(1)
    },
    60_000,
  )
})
