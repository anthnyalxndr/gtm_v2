import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { RawSession } from '../src/report/parse-records'
import { parseScenario, resolveScenario, runnableFromEnv } from '../src/scenario/schema'
import { runSession, type RunOptions } from '../src/session/run-session'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

// The page under test has no container, so no authorization code is needed and these run
// wherever `pnpm browsers` has been run. CI has no Chromium. Each session waits five seconds
// for a container that never comes, so the sessions run side by side.
const enabled = existsSync(chromium.executablePath())

const pushed = (raw: RawSession) => raw.dataLayer.map((p) => p.value as Record<string, unknown>)
const pushedEvents = (raw: RawSession) => pushed(raw).map((v) => v.event)

describe.skipIf(!enabled)('run hooks (needs Chromium from `pnpm browsers`)', () => {
  let site: FixtureSite
  let videoDir: string
  beforeAll(async () => {
    site = await startFixtureSite()
    videoDir = await mkdtemp(join(tmpdir(), 'gtm-preview-hooks-'))
  })
  afterAll(async () => {
    await site.close()
    await rm(videoDir, { recursive: true, force: true })
  })

  const run = (extra: Record<string, unknown>, opts: RunOptions) =>
    runSession(
      runnableFromEnv(
        resolveScenario(
          parseScenario({
            name: 'hooks',
            startUrl: site.baseUrl + '/records.html',
            container: { id: 'GTM-FIXTURE', environment: 2, authCodeEnv: 'UNUSED_CODE' },
            settleMs: 100,
            ...extra,
          }),
          { UNUSED_CODE: 'unused-code' },
          fileURLToPath(new URL('.', import.meta.url)),
        ),
      ),
      opts,
    )
  const noHookFailed = (raw: RawSession) => {
    expect(raw.failedHook).toBeUndefined()
    expect(raw.errors).toEqual([expect.stringContaining('never requested container GTM-FIXTURE')])
  }

  it.concurrent(
    'each hook runs at its moment around the steps',
    async () => {
      let pagesAtOnContext: number | undefined
      let headers: Record<string, string> = {}
      let atBeforeClose: { closed: boolean; title: string } | undefined
      const push = (event: string) => `window.dataLayer.push({ event: '${event}' })`
      const raw = await run(
        { steps: [{ kind: 'push', data: { event: 'step' } }] },
        {
          contextOptions: {
            extraHTTPHeaders: { 'X-Fixture': 'from-context-options' },
            recordVideo: { dir: videoDir },
          },
          initScripts: ["window.initScriptValue = 'from-init-script'"],
          onContext: async (context) => {
            pagesAtOnContext = context.pages().length
            await context.addCookies([{ name: 'seeded', value: '1', url: site.baseUrl }])
          },
          afterLoad: async (page) => {
            expect(page.url()).toBe(site.baseUrl + '/records.html')
            headers = await page.evaluate(async () => (await fetch('/request-headers')).json())
            // Long enough for a step that did not wait for this hook to get in first.
            await page.waitForTimeout(200)
            await page.evaluate(push('after_load'))
          },
          beforeClose: async (page) => {
            atBeforeClose = { closed: page.isClosed(), title: await page.title() }
            await page.evaluate(push('before_close'))
          },
        },
      )
      noHookFailed(raw)
      expect(pagesAtOnContext).toBe(0)
      expect(headers).toMatchObject({ 'x-fixture': 'from-context-options', cookie: 'seeded=1' })
      expect(atBeforeClose).toEqual({
        closed: false,
        title: 'Fixture that writes debug records itself',
      })
      expect(pushed(raw)).toEqual([
        { event: 'page_script', initScriptValue: 'from-init-script' },
        { event: 'after_load' },
        { event: 'step' },
        { event: 'before_close' },
      ])
      // The context is closed before the run resolves, so the video is already complete.
      const videos = await readdir(videoDir)
      expect(videos).toEqual([expect.stringMatching(/\.webm$/)])
      const { size } = await stat(join(videoDir, videos[0]!))
      expect(size).toBeGreaterThan(0)
      await new Promise((r) => setTimeout(r, 500))
      expect((await stat(join(videoDir, videos[0]!))).size).toBe(size)
    },
    60_000,
  )

  it.concurrent(
    'afterLoad runs before the flow driver, and both can wait for a record they cause',
    async () => {
      let fromHook: number | undefined
      const raw = await run(
        { driver: './fixtures/drivers/wait-for-record.mjs' },
        {
          afterLoad: async (page, ctx) => {
            const record = await ctx.waitForRecord(
              (r) => r.key?.eventName === 'timer_done',
              () => page.click('#start-timer'),
            )
            fromHook = record.key?.eventId
          },
        },
      )
      noHookFailed(raw)
      // Record 1 is the one the page pushed while loading, which neither wait may accept.
      expect(raw.records.map((r) => r.key?.eventId)).toEqual([1, 2, 3])
      expect(fromHook).toBe(2)
      expect(pushed(raw).at(-1)).toEqual({ event: 'driver_saw_record', eventId: 3 })
    },
    60_000,
  )

  it.concurrent(
    'a hook that throws ends the run before the steps and keeps what was captured',
    async () => {
      const raw = await run(
        { steps: [{ kind: 'push', data: { event: 'step' } }] },
        {
          afterLoad: async (_page, ctx) => {
            await ctx.waitForRecord(
              (r) => r.key?.eventName === 'never',
              () => {},
              50,
            )
          },
        },
      )
      expect(raw.failedHook).toBe('afterLoad')
      expect(raw.errors[0]).toBe(
        'the afterLoad hook failed and ended the run: GTM reported no matching record within 50ms of the action starting',
      )
      expect(pushedEvents(raw)).toEqual(['page_script'])
      expect(raw.records).toHaveLength(1)
    },
    60_000,
  )
})
