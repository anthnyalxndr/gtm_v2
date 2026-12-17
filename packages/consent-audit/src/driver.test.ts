import { fileURLToPath } from 'node:url'
import type { DriverContext, RawRecord } from '@anthnyalxndr/gtm-preview/lib'
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import {
  ConsentDriverError,
  consentDriverContext,
  isConsentUpdate,
  loadConsentDriver,
  runConsentDriver,
} from './driver'

const fixture = (name: string) =>
  fileURLToPath(new URL(`../test/fixtures/drivers/${name}`, import.meta.url))

describe('loadConsentDriver', () => {
  it('imports a module with a default function export', async () => {
    expect(typeof (await loadConsentDriver(fixture('cta.mjs')))).toBe('function')
  })
  it('names the file when it does not exist', async () => {
    await expect(loadConsentDriver(fixture('missing.mjs'))).rejects.toThrow(
      /missing\.mjs: file not found/,
    )
  })
  it('rejects a module without a default function', async () => {
    await expect(loadConsentDriver(fixture('no-default.mjs'))).rejects.toThrow(
      /default export must be a function/,
    )
  })
})

describe('runConsentDriver', () => {
  it('wraps a throwing driver in an error that names the file', async () => {
    const path = fixture('throws.mjs')
    const driver = await loadConsentDriver(path)
    const ctx = consentDriverContext({} as DriverContext)
    const err = await runConsentDriver(driver, path, {} as Page, ctx).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ConsentDriverError)
    expect((err as Error).message).toMatch(/consent driver .*throws\.mjs: boom from the driver/)
  })
})

describe('isConsentUpdate', () => {
  const record = (fields: Partial<RawRecord>) =>
    ({ capturedAt: 0, messageType: 'CONSENT_STATE', ...fields }) as RawRecord
  it('takes a CONSENT_STATE update and nothing else', () => {
    expect(isConsentUpdate(record({ command: 'update' }))).toBe(true)
    expect(isConsentUpdate(record({ command: 'default' }))).toBe(false)
    expect(isConsentUpdate(record({ messageType: 'EVENT_STARTED', command: 'update' }))).toBe(false)
  })
})

describe('ctx.waitForConsentUpdate', () => {
  /**
   * gtm-preview's waitForRecord, over a list of records instead of a page: it starts the action
   * and takes the first matching record captured since, in the words it uses when none comes.
   */
  const contextWith = (records: RawRecord[]): DriverContext => ({
    waitForEvent: async () => {},
    log: () => {},
    waitForRecord: async (predicate, action, timeoutMs = 10_000) => {
      const startedAt = Date.now()
      await action()
      const found = records.find((r) => r.capturedAt >= startedAt && predicate(r))
      if (!found) {
        throw new Error(
          `GTM reported no matching record within ${timeoutMs}ms of the action starting`,
        )
      }
      return found
    },
  })
  const consent = (command: string, capturedAt: number) =>
    ({ messageType: 'CONSENT_STATE', command, capturedAt }) as RawRecord
  const onLoad = consent('update', Date.now() - 1000)
  const soon = () => Date.now() + 5

  it('resolves for an update the click pushes before it returns', async () => {
    const records = [onLoad]
    const ctx = consentDriverContext(contextWith(records))
    const click = async () => void records.push(consent('update', soon()))
    await expect(ctx.waitForConsentUpdate(click)).resolves.toBeUndefined()
  })

  it('does not take an update the page pushed while loading for the one the click causes', async () => {
    const ctx = consentDriverContext(contextWith([onLoad]))
    await expect(ctx.waitForConsentUpdate(async () => {}, { timeoutMs: 5 })).rejects.toThrow(
      /GTM recorded no consent update within 5ms of the click/,
    )
  })

  it('does not take a consent default for an update', async () => {
    const records: RawRecord[] = []
    const ctx = consentDriverContext(contextWith(records))
    const click = async () => void records.push(consent('default', soon()))
    await expect(ctx.waitForConsentUpdate(click, { timeoutMs: 5 })).rejects.toThrow(
      /no consent update/,
    )
  })

  it('lets the caller watch the whole wait, from before the click until the update', async () => {
    const order: string[] = []
    const records: RawRecord[] = []
    const ctx = consentDriverContext(contextWith(records), async (wait) => {
      order.push('watch')
      await wait()
      order.push('updated')
    })
    await ctx.waitForConsentUpdate(async () => {
      order.push('click')
      records.push(consent('update', soon()))
    })
    expect(order).toEqual(['watch', 'click', 'updated'])
  })

  it('reports a click that fails as itself', async () => {
    const ctx = consentDriverContext({
      ...contextWith([]),
      waitForRecord: async (_predicate, action) => {
        await action()
        throw new Error('unreachable')
      },
    })
    const click = async () => {
      throw new Error('button not found')
    }
    await expect(ctx.waitForConsentUpdate(click)).rejects.toThrow('button not found')
  })

  it('keeps everything gtm-preview gives a driver', () => {
    const base = contextWith([])
    const ctx = consentDriverContext(base)
    expect(ctx.waitForEvent).toBe(base.waitForEvent)
    expect(ctx.waitForRecord).toBe(base.waitForRecord)
    expect(ctx.log).toBe(base.log)
  })
})
