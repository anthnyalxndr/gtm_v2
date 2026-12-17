import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { EvidenceManifest } from '../src/evidence'
import { buildReport } from '../src/report/parse-records'
import {
  parseScenario,
  resolveScenario,
  runnableFromEnv,
  type RunnableScenario,
} from '../src/scenario/schema'
import { startSessionEvidence, type SessionEvidenceRecorder } from '../src/session/evidence'
import { ContainerLoadError, runSession } from '../src/session/run-session'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

// No secret is needed, so these run wherever `pnpm browsers` has been run. CI has no Chromium.
const enabled = existsSync(chromium.executablePath())

describe.skipIf(!enabled)('session evidence (needs Chromium from `pnpm browsers`)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite()
  })
  afterAll(() => site.close())

  let dir: string
  let browser: Browser
  let evidence: SessionEvidenceRecorder
  let context: BrowserContext
  let page: Page
  const open = async () => {
    evidence = await startSessionEvidence({ dir, label: 'fixture', browser })
    context = await browser.newContext(evidence.contextOptions)
    await evidence.attach(context)
    // The fixture page asks for Google's hosts; nothing but the fixture server may be reached.
    await context.route(
      (url) => url.origin !== site.baseUrl,
      (route) => route.abort(),
    )
    page = await context.newPage()
    await page.goto(site.baseUrl + '/')
  }
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gtm-preview-session-evidence-'))
    browser = await chromium.launch()
    await open()
  })
  afterEach(async () => {
    await browser.close()
    await rm(dir, { recursive: true, force: true })
  })

  const readManifest = async () =>
    JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as EvidenceManifest
  /** Not page.setContent: it reopens the document, which removes the listener that sees clicks. */
  const setBody = (html: string) =>
    page.evaluate((html) => void (document.body.innerHTML = html), html)
  const silent = () => {}
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

  it('returns the files of the manifest and the cookie jar as it stood at each phase', async () => {
    const setCookie = (name: string) =>
      context.addCookies([{ name, value: 'v', url: site.baseUrl }])
    await setCookie('first')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(() => page.click('#cta'))
    await setCookie('second')
    await evidence.capture('after-consent', page)
    await setCookie('third')
    await evidence.capture('end', page)
    const { evidence: result, warnings } = await evidence.finish()

    const manifest = await readManifest()
    expect(result.dir).toBe(dir)
    expect(result.files).toEqual(manifest.files)
    expect(result.omitted).toEqual([])
    expect(warnings).toEqual([])
    const kinds = result.files.map((f) => f.path.replace(/^\d{8}T\d{6}\.\d{3}Z-/, ''))
    expect(kinds.filter((k) => !k.endsWith('.webm')).sort()).toEqual([
      'after-consent.cookies.json',
      'after-consent.png',
      'before-consent.cookies.json',
      'before-consent.png',
      'end.cookies.json',
      'end.png',
    ])
    expect(kinds.filter((k) => k.endsWith('.webm'))).toHaveLength(1)
    const names = (phase: 'before-consent' | 'after-consent' | 'end') =>
      result.cookies[phase]?.cookies.map((c) => c.name)
    expect(names('before-consent')).toEqual(['first'])
    expect(names('after-consent')).toEqual(['first', 'second'])
    expect(names('end')).toEqual(['first', 'second', 'third'])
  })

  it('ends before-consent at the last click the page received during the wait', async () => {
    await evidence.capture('before-consent', page)
    await page.click('#cta')
    let between = 0
    let landed = 0
    await evidence.watchChoice(async () => {
      // A first click that opens the banner's settings, then the one that makes the choice.
      await page.click('#cta')
      await tick()
      between = Date.now()
      await tick()
      await page.click('#cta')
      await tick()
      landed = Date.now()
      await tick()
    })
    await page.click('#cta')
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const captured = Date.now()
    await evidence.capture('end', page)

    const { phases, warnings } = await evidence.finish()
    // Several clicks leave open which of them was the choice, so the reader is told.
    expect(warnings).toEqual([
      expect.stringMatching(/2 clicks.*\(2 ordinary, 0 made by a script\)/),
    ])
    expect(phases.map((w) => w.phase)).toEqual(['before-consent', 'after-consent', 'end'])
    expect(phases[0]!.until).toBeGreaterThan(between)
    expect(phases[0]!.until).toBeLessThanOrEqual(landed)
    expect(phases[1]!.until).toBeGreaterThan(landed)
    expect(phases[1]!.until).toBeLessThanOrEqual(captured)
    expect(phases[2]).toEqual({ phase: 'end' })
  })

  it('does not take a click the page makes itself after the choice for the choice', async () => {
    await evidence.capture('before-consent', page)
    let landed = 0
    await evidence.watchChoice(async () => {
      await page.click('#cta')
      await tick()
      landed = Date.now()
      await tick()
      await page.evaluate(() => document.querySelector<HTMLElement>('#cta')!.click())
      await tick()
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(phases[0]!.until).toBeLessThanOrEqual(landed)
    expect(warnings).toEqual([
      expect.stringMatching(/2 clicks.*\(1 ordinary, 1 made by a script\)/),
    ])
  })

  it('takes a scripted click for the choice when the driver made no other', async () => {
    await evidence.capture('before-consent', page)
    let landed = 0
    await evidence.watchChoice(async () => {
      await page.evaluate(() => document.querySelector<HTMLElement>('#cta')!.click())
      await tick()
      landed = Date.now()
      await tick()
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(phases[0]!.until).toBeLessThanOrEqual(landed)
    expect(warnings).toEqual([
      expect.stringMatching(/1 click .*\(0 ordinary, 1 made by a script\)/),
    ])
  })

  it('warns of nothing when the only click was an ordinary one', async () => {
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(() => page.click('#cta'))
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([])
  })

  it('warns when an ordinary click opens the settings and a scripted one makes the choice', async () => {
    await setBody('<button id="settings">Settings</button><button id="allow">Allow</button>')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#settings')
      await tick()
      await page.locator('#allow').dispatchEvent('click')
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { warnings } = await evidence.finish()
    expect(warnings).toEqual([expect.stringMatching(/\(1 ordinary, 1 made by a script\)/)])
    expect(warnings[0]).toMatch(/wrong phase, in either direction/)
  })

  it('warns when the page clicks something and the choice itself fires no click', async () => {
    await setBody('<a id="other" href="#x">Other</a><button id="allow">Allow</button>')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.evaluate(() => {
        const allow = document.querySelector<HTMLElement>('#allow')!
        // A banner that closes on mousedown: the button is gone before a click can happen.
        allow.addEventListener('mousedown', () => allow.remove())
        document.querySelector<HTMLElement>('#other')!.click()
      })
      await tick()
      await page.click('#allow')
      expect(await page.locator('#allow').count()).toBe(0)
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([
      expect.stringMatching(/1 click .*\(0 ordinary, 1 made by a script\).*wrong phase/),
    ])
  })

  it('writes its warnings without the names of our functions', async () => {
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#cta')
      await page.click('#cta')
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings.join()).not.toMatch(/ctx\.|waitForConsentUpdate/)
  })

  it('ends before-consent where the consent driver ended, with a warning, when it saw no click', async () => {
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(tick)
    const ended = Date.now()
    evidence.consentDriverDone()
    await tick()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(phases[0]!.until).toBeGreaterThanOrEqual(ended)
    expect(phases[0]!.until).toBeLessThan(phases[1]!.until!)
    expect(warnings).toEqual([expect.stringMatching(/saw no click/)])
  })

  it('sees a click inside a frame, where many banners live', async () => {
    await page.setContent('<iframe srcdoc="<button>Allow</button>"></iframe>')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(() => page.frameLocator('iframe').getByRole('button').click())
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([])
  })

  it('ends before-consent once it is captured when nothing is clicked', async () => {
    const start = Date.now()
    await evidence.capture('before-consent', page)
    const captured = Date.now()
    await evidence.capture('end', page)
    const { phases, warnings } = await evidence.finish()
    expect(warnings).toEqual([])
    expect(phases).toEqual([
      { phase: 'before-consent', until: expect.any(Number) as number },
      { phase: 'end' },
    ])
    expect(phases[0]!.until).toBeGreaterThanOrEqual(start)
    expect(phases[0]!.until).toBeLessThanOrEqual(captured)
  })

  it('gives what was captured a manifest when the session fails', async () => {
    await evidence.capture('before-consent', page)
    await evidence.abandon(silent)
    const paths = (await readManifest()).files.map((f) => f.path)
    expect(paths.filter((p) => p.endsWith('-before-consent.png'))).toHaveLength(1)
    expect(paths.filter((p) => p.endsWith('.webm'))).toHaveLength(1)
  })

  it('does so when the browser is already gone', async () => {
    await evidence.capture('before-consent', page)
    await browser.close()
    await evidence.abandon(silent)
    expect((await readManifest()).files.length).toBeGreaterThanOrEqual(3)
  })

  it('leaves the directory empty when nothing was captured, so a retry can use it', async () => {
    const popup = await context.newPage()
    await popup.close()
    await evidence.abandon(silent)
    expect(await readdir(dir)).toEqual([])
    await open()
    await evidence.capture('end', page)
    await expect(evidence.finish()).resolves.toBeDefined()
  })
})

// The fixture page sends vendor-shaped requests of its own, so a whole run can be checked without
// a container: nothing here needs a real authorization code. The same with GTM's real debug feed
// is in run-session.integration.test.ts.
describe.skipIf(!enabled)('runSession with an evidence directory and no container', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite()
  })
  afterAll(() => site.close())
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gtm-preview-run-evidence-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const run = (scenario: Record<string, unknown>) =>
    runSession(
      runnableFromEnv(
        resolveScenario(
          parseScenario({
            name: 'fixture',
            startUrl: site.baseUrl + '/',
            container: { id: 'GTM-ABSENT1', environment: 2, authCodeEnv: 'NOT_A_CODE' },
            settleMs: 300,
            ...scenario,
          }),
          { NOT_A_CODE: 'not-a-real-code' },
          new URL('.', import.meta.url).pathname,
        ),
      ),
      { evidenceDir: dir },
    )
  const manifestKinds = async () => {
    const body = await readFile(join(dir, 'manifest.json'), 'utf8')
    return (JSON.parse(body) as EvidenceManifest).files
      .map(({ path }) =>
        path.endsWith('.webm') ? 'video' : path.replace(/^\d{8}T\d{6}\.\d{3}Z-/, ''),
      )
      .sort()
  }

  it('counts a hit as before-consent until the click lands, however long the banner takes', async () => {
    const startUrl = site.baseUrl + '/slow-banner.html'
    const raw = await run({
      startUrl,
      consent: { path: 'accept', driver: './fixtures/drivers/slow-banner-accept.mjs' },
      driver: './fixtures/drivers/flow-ping.mjs',
    })
    expect(raw.errors.filter((e) => e.startsWith('evidence'))).toEqual([])
    expect(await manifestKinds()).toEqual([
      'after-consent.cookies.json',
      'after-consent.png',
      'before-consent.cookies.json',
      'before-consent.png',
      'end.cookies.json',
      'end.png',
      'video',
    ])
    const report = buildReport(raw, {
      scenario: { name: 'fixture', startUrl },
      container: { id: 'GTM-ABSENT1', environment: 2 },
      hitPolicy: 'dry',
    })
    expect(report.hits.map((h) => [h.eventName, h.phase])).toEqual([
      ['on_load', 'before-consent'],
      ['while_sliding', 'before-consent'],
      ['after_click', 'after-consent'],
      ['flow', 'end'],
    ])
    expect(Object.keys(report.evidence!.cookies)).toEqual([
      'before-consent',
      'after-consent',
      'end',
    ])
  }, 60_000)

  it('writes no after-consent phase when the scenario names no consent path', async () => {
    const raw = await run({})
    expect(await manifestKinds()).toEqual([
      'before-consent.cookies.json',
      'before-consent.png',
      'end.cookies.json',
      'end.png',
      'video',
    ])
    expect(raw.phases?.map((w) => w.phase)).toEqual(['before-consent', 'end'])
  }, 60_000)

  it('leaves a manifest for what it captured when the flow driver fails', async () => {
    await expect(run({ driver: './fixtures/drivers/throws.mjs' })).rejects.toThrow(
      /throws\.mjs: boom from the driver/,
    )
    expect(await manifestKinds()).toEqual([
      'before-consent.cookies.json',
      'before-consent.png',
      'video',
    ])
  }, 60_000)

  it('leaves the directory empty when the container is rejected, so the CLI can retry', async () => {
    const container = { id: 'GTM-FIXTURE', environment: 2, authCodeEnv: 'NOT_A_CODE' }
    await expect(run({ container })).rejects.toThrow(/GTM-FIXTURE env-2 returned HTTP 4\d\d/)
    expect(await readdir(dir)).toEqual([])
  }, 60_000)
})

describe.skipIf(!enabled)('a run whose containers are rejected', () => {
  it('names every rejected container, the ones in alsoInstrument included', async () => {
    const site = await startFixtureSite()
    try {
      const container = (id: string) => ({ id, environment: 2, authCodeEnv: 'NOT_A_CODE' })
      const scenario = resolveScenario(
        parseScenario({
          name: 'rejected',
          startUrl: site.baseUrl + '/two-containers.html',
          container: container('GTM-FIXTURE'),
          alsoInstrument: [container('GTM-SECOND')],
        }),
        { NOT_A_CODE: 'not-a-real-code' },
      )
      const err = await runSession(runnableFromEnv(scenario)).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(ContainerLoadError)
      expect((err as ContainerLoadError).rejected).toEqual(['GTM-FIXTURE', 'GTM-SECOND'])
      expect((err as Error).message).toMatch(/GTM-FIXTURE env-2.*GTM-SECOND env-2/)
    } finally {
      await site.close()
    }
  }, 60_000)
})

describe('runSession with an evidence directory', () => {
  it('refuses to pause, because a person may close the page before the last capture', async () => {
    await expect(
      runSession({} as RunnableScenario, { evidenceDir: 'never-created', pause: true }),
    ).rejects.toThrow(/evidenceDir.*pause/)
  })
})
