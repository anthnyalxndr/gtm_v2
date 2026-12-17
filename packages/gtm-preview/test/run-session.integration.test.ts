import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { EvidenceManifest } from '../src/evidence'
import { buildReport } from '../src/report/parse-records'
import { SessionReportSchema } from '../src/report/types'
import { serialiseReport } from '../src/report/write'
import { parseScenario, resolveScenario, runnableFromEnv } from '../src/scenario/schema'
import { runSession } from '../src/session/run-session'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

const CONTAINER = 'GTM-WNX8FFXW'
const AUTH_ENV = 'GTM_AUTH_WNX8FFXW'
const enabled = Boolean(process.env[AUTH_ENV])

describe.skipIf(!enabled)('runSession against the test container (needs GTM_AUTH_WNX8FFXW)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite(CONTAINER)
  })
  afterAll(() => site.close())

  it('loads the debug build, records GTM verdicts, and aborts hits in dry mode', async () => {
    const scenario = resolveScenario(
      parseScenario({
        name: 'integration',
        startUrl: site.baseUrl + '/',
        container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
        steps: [
          { kind: 'click', selector: '#cta' },
          { kind: 'waitForEvent', event: 'cta_click' },
          { kind: 'push', data: { event: 'form_submit', form_id: 'contact' } },
          { kind: 'waitForEvent', event: 'form_submit' },
        ],
      }),
      process.env,
    )
    const raw = await runSession(runnableFromEnv(scenario))
    expect(raw.errors).toEqual([])
    expect(raw.debugBuildLoaded).toBe(true)
    expect(JSON.stringify(raw)).not.toContain(scenario.authCode!)

    const report = buildReport(raw, {
      scenario: { name: scenario.name, startUrl: scenario.startUrl },
      container: { id: CONTAINER, environment: 2 },
      hitPolicy: 'dry',
    })
    const fs = report.events.find((e) => e.eventName === 'form_submit')
    expect(fs?.tags.map((t) => [t.name, t.decision, t.status])).toEqual([
      ['GA4 - form_submit', 'execute', 'execute_succeeded'],
    ])
    expect(report.hits.length).toBeGreaterThan(0)
    expect(report.hits.every((h) => h.outcome === 'aborted')).toBe(true)
  }, 60_000)

  it('fails with a clear error when the authorization code is wrong', async () => {
    const scenario = resolveScenario(
      parseScenario({
        name: 'bad-code',
        startUrl: site.baseUrl + '/',
        container: { id: CONTAINER, environment: 2, authCodeEnv: 'GTM_AUTH_BAD' },
        settleMs: 200,
      }),
      { GTM_AUTH_BAD: 'not-a-real-code' },
    )
    await expect(runSession(runnableFromEnv(scenario))).rejects.toThrow(/HTTP 403/)
  }, 60_000)
})

describe.skipIf(!enabled)('runSession with a recorded driver (needs GTM_AUTH_WNX8FFXW)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite(CONTAINER)
  })
  afterAll(() => site.close())

  it('runs a codegen-shaped driver unchanged and captures both pages', async () => {
    const scenario = resolveScenario(
      parseScenario({
        name: 'driver',
        startUrl: site.baseUrl + '/',
        container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
        driver: './fixtures/drivers/codegen-like.mjs',
      }),
      process.env,
      new URL('.', import.meta.url).pathname,
    )
    const raw = await runSession(runnableFromEnv(scenario))
    expect(raw.errors).toEqual([])
    const names = raw.records
      .filter((r) => r.messageType === 'EVENT_STARTED')
      .map((r) => r.key?.eventName)
    expect(names).toContain('cta_click')
    expect(names).toContain('form_submit')
    expect(names).toContain('page2_ready')
    const groups = new Set(raw.records.map((r) => r.key?.groupId).filter(Boolean))
    expect(groups.size).toBe(2)
  }, 90_000)

  it('exits with a DriverError naming the file when the driver throws', async () => {
    const scenario = resolveScenario(
      parseScenario({
        name: 'driver-throws',
        startUrl: site.baseUrl + '/',
        container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
        driver: './fixtures/drivers/throws.mjs',
        settleMs: 0,
      }),
      process.env,
      new URL('.', import.meta.url).pathname,
    )
    await expect(runSession(runnableFromEnv(scenario))).rejects.toThrow(
      /throws\.mjs: boom from the driver/,
    )
  }, 60_000)
})

describe.skipIf(!enabled)('recording a session to a driver (needs GTM_AUTH_WNX8FFXW)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite(CONTAINER)
  })
  afterAll(() => site.close())

  it('writes the recorder output for the steps it performed, and the converted driver replays', async () => {
    const { mkdtemp, readFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { writeFile } = await import('node:fs/promises')
    const { driverFromCodegen } = await import('../src/session/codegen-to-driver')
    const dir = await mkdtemp(join(tmpdir(), 'gtm-preview-rec-'))
    const recordTo = join(dir, 'codegen.js')
    const scenario = resolveScenario(
      parseScenario({
        name: 'record',
        startUrl: site.baseUrl + '/',
        container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
        settleMs: 300,
        steps: [
          { kind: 'click', selector: '#cta' },
          { kind: 'fill', selector: '#email', value: 'someone@example.com' },
          { kind: 'click', selector: '#submit' },
          { kind: 'waitForEvent', event: 'form_submit' },
        ],
      }),
      process.env,
    )
    await runSession(runnableFromEnv(scenario), { recordTo })
    const source = await readFile(recordTo, 'utf8')
    expect(source).toContain("getByRole('button', { name: 'Call to action' }).click()")
    expect(source).toContain("fill('someone@example.com')")

    const driverPath = join(dir, 'recorded.mjs')
    await writeFile(driverPath, driverFromCodegen(source, { startUrl: site.baseUrl + '/' }), 'utf8')
    const replay = resolveScenario(
      parseScenario({
        name: 'replay',
        startUrl: site.baseUrl + '/',
        container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
        driver: driverPath,
        settleMs: 1500,
      }),
      process.env,
    )
    const raw = await runSession(runnableFromEnv(replay))
    const names = raw.records
      .filter((r) => r.messageType === 'EVENT_STARTED')
      .map((r) => r.key?.eventName)
    expect(names).toContain('cta_click')
    expect(names).toContain('form_submit')
  }, 120_000)
})

describe.skipIf(!enabled)('consent paths on a Cookiebot banner (needs GTM_AUTH_WNX8FFXW)', () => {
  const accept = '../scenarios/flows/consent/cookiebot-accept.mjs'
  const decline = '../scenarios/flows/consent/cookiebot-decline.mjs'
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite(CONTAINER)
  })
  afterAll(() => site.close())

  type Raw = Awaited<ReturnType<typeof runSession>>
  const runnable = (scenario: Record<string, unknown>) =>
    runnableFromEnv(
      resolveScenario(
        parseScenario({
          name: 'consent',
          startUrl: site.baseUrl + '/cookiebot.html',
          container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
          settleMs: 500,
          ...scenario,
        }),
        process.env,
        new URL('.', import.meta.url).pathname,
      ),
    )
  const ctaSteps = [
    { kind: 'click', selector: '#cta' },
    { kind: 'waitForEvent', event: 'cta_click' },
  ]
  const reportOf = (raw: Raw) =>
    buildReport(raw, {
      scenario: { name: 'consent', startUrl: site.baseUrl + '/cookiebot.html' },
      container: { id: CONTAINER, environment: 2 },
      hitPolicy: 'dry',
    })
  /** Where GTM recorded the consent updates and where the flow's first event started. */
  const order = (raw: Raw) => ({
    updates: raw.records.flatMap((r, i) =>
      r.messageType === 'CONSENT_STATE' && r.command === 'update' ? [i] : [],
    ),
    flow: raw.records.findIndex(
      (r) => r.messageType === 'EVENT_STARTED' && r.key?.eventName === 'cta_click',
    ),
  })
  /** What each page read from navigator.globalPrivacyControl in its first script. */
  const gpcSeenByPages = (raw: Raw) =>
    raw.dataLayer.flatMap((p) => {
      const v = p.value as Record<string, unknown>
      return 'global_privacy_control' in v ? [v.global_privacy_control] : []
    })

  it('accepts before the steps run, so the first flow event sees consent granted', async () => {
    const raw = await runSession(
      runnable({ consent: { path: 'accept', driver: accept }, steps: ctaSteps }),
    )
    expect(raw.errors).toEqual([])
    const { updates, flow } = order(raw)
    expect(updates).toHaveLength(1)
    expect(flow).toBeGreaterThan(updates[0]!)

    const report = reportOf(raw)
    expect(report.consent).toEqual({ path: 'accept', driver: accept, gpc: false })
    const consentAt = (name: string) => report.events.find((e) => e.eventName === name)?.consent
    expect(consentAt('gtm.js')).toMatchObject({ ad_storage: false, analytics_storage: false })
    expect(consentAt('cta_click')).toMatchObject({ ad_storage: true, analytics_storage: true })
  }, 60_000)

  it('waits for the update the click causes when the page pushed one while loading', async () => {
    const raw = await runSession(
      runnable({
        startUrl: site.baseUrl + '/cookiebot.html?update-on-load',
        consent: { path: 'accept', driver: accept },
        steps: ctaSteps,
      }),
    )
    const { updates, flow } = order(raw)
    expect(updates).toHaveLength(2)
    expect(flow).toBeGreaterThan(updates[1]!)
    expect(reportOf(raw).events.find((e) => e.eventName === 'cta_click')?.consent).toMatchObject({
      ad_storage: true,
      analytics_storage: true,
    })
  }, 60_000)

  it('declines before a separately recorded flow driver runs', async () => {
    const raw = await runSession(
      runnable({
        consent: { path: 'decline', driver: decline },
        driver: './fixtures/drivers/cta.mjs',
      }),
    )
    expect(raw.errors).toEqual([])
    const { updates, flow } = order(raw)
    expect(updates).toHaveLength(1)
    expect(flow).toBeGreaterThan(updates[0]!)
    const report = reportOf(raw)
    expect(report.consent).toEqual({ path: 'decline', driver: decline, gpc: false })
    expect(report.events.find((e) => e.eventName === 'cta_click')?.consent).toMatchObject({
      ad_storage: false,
      analytics_storage: false,
    })
  }, 60_000)

  it('sends Global Privacy Control on every request and to every page, clicking nothing', async () => {
    const before = site.requests.length
    const raw = await runSession(
      runnable({
        consent: { path: 'gpc' },
        steps: [
          ...ctaSteps,
          { kind: 'click', selector: '#next' },
          { kind: 'waitForEvent', event: 'page2_ready' },
        ],
      }),
    )
    expect(raw.errors).toEqual([])
    const seen = site.requests.slice(before)
    // The document, an image, a script's fetch, and a second document after a navigation.
    const count = (path: string) => seen.filter((r) => r.path === path).length
    expect(count('/cookiebot.html')).toBe(1)
    expect(count('/pixel.png')).toBe(1)
    expect(count('/page2.html')).toBe(2)
    expect(seen.filter((r) => r.headers['sec-gpc'] !== '1')).toEqual([])
    expect(gpcSeenByPages(raw)).toEqual([true, true])
    expect(order(raw).updates).toEqual([])
    expect(reportOf(raw).consent).toEqual({ path: 'gpc', gpc: true })
  }, 60_000)

  it('sends no signal and clicks nothing when the scenario names no consent path', async () => {
    const before = site.requests.length
    const raw = await runSession(runnable({ steps: ctaSteps }))
    expect(site.requests.slice(before).filter((r) => 'sec-gpc' in r.headers)).toEqual([])
    expect(gpcSeenByPages(raw)).toEqual([false])
    expect(order(raw).updates).toEqual([])
    expect(reportOf(raw).consent).toEqual({ path: 'none', gpc: false })
  }, 60_000)

  it('produces no session when the consent driver fails', async () => {
    const driver = './fixtures/drivers/throws.mjs'
    await expect(
      runSession(runnable({ consent: { path: 'accept', driver }, steps: ctaSteps })),
    ).rejects.toThrow(/throws\.mjs: boom from the driver/)
  }, 60_000)

  it('leaves the banner click out of a flow recorded under a consent path', async () => {
    const { mkdtemp, readFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const recordTo = join(await mkdtemp(join(tmpdir(), 'gtm-preview-rec-')), 'codegen.js')
    await runSession(runnable({ consent: { path: 'accept', driver: accept }, steps: ctaSteps }), {
      recordTo,
    })
    const source = await readFile(recordTo, 'utf8')
    expect(source).toContain("getByRole('button', { name: 'Call to action' }).click()")
    expect(source).not.toMatch(/Allow all|Cybot/)
  }, 60_000)
})

describe.skipIf(!enabled)('a run with an evidence directory (needs GTM_AUTH_WNX8FFXW)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite(CONTAINER)
  })
  afterAll(() => site.close())
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gtm-preview-run-evidence-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const startUrl = () => site.baseUrl + '/cookiebot.html'
  const runnable = (
    scenario: Record<string, unknown>,
    env: Record<string, string | undefined> = process.env,
  ) =>
    runnableFromEnv(
      resolveScenario(
        parseScenario({
          name: 'evidence',
          startUrl: startUrl(),
          container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
          settleMs: 500,
          ...scenario,
        }),
        env,
        new URL('.', import.meta.url).pathname,
      ),
    )
  const reportOf = (raw: Awaited<ReturnType<typeof runSession>>) =>
    buildReport(raw, {
      scenario: { name: 'evidence', startUrl: startUrl() },
      container: { id: CONTAINER, environment: 2 },
      hitPolicy: 'dry',
    })
  const readManifest = async () =>
    JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as EvidenceManifest
  /** File names without the timestamp, and every video as one name. */
  const kinds = (files: { path: string }[]) =>
    files
      .map(({ path }) =>
        path.endsWith('.webm') ? 'video' : path.replace(/^\d{8}T\d{6}\.\d{3}Z-/, ''),
      )
      .sort()
  const submit = { kind: 'push', data: { event: 'form_submit', form_id: 'contact' } }

  it('captures three phases when a consent driver runs, and tells hits apart by the click', async () => {
    const raw = await runSession(
      runnable({
        consent: { path: 'accept', driver: './fixtures/drivers/hit-then-accept.mjs' },
        steps: [submit, { kind: 'waitForEvent', event: 'form_submit', count: 3 }],
        settleMs: 1500,
      }),
      { evidenceDir: dir },
    )
    expect(raw.errors).toEqual([])
    const manifest = await readManifest()
    expect(kinds(manifest.files)).toEqual([
      'after-consent.cookies.json',
      'after-consent.png',
      'before-consent.cookies.json',
      'before-consent.png',
      'end.cookies.json',
      'end.png',
      'video',
    ])
    expect(manifest.omitted).toEqual([])
    expect(manifest.label).toBe('evidence, consent path accept')
    expect((await readdir(dir)).sort()).toEqual(
      [...manifest.files.map((f) => f.path), 'manifest.json'].sort(),
    )

    const report = SessionReportSchema.parse(JSON.parse(serialiseReport(reportOf(raw))))
    expect(report.evidence).toMatchObject({ dir, files: manifest.files, omitted: [] })
    const phases = ['before-consent', 'after-consent', 'end'] as const
    for (const phase of phases) {
      const file = manifest.files.find((f) => f.path.endsWith(`-${phase}.cookies.json`))!
      expect(report.evidence!.cookies[phase]).toEqual(
        JSON.parse(await readFile(join(dir, file.path), 'utf8')),
      )
    }
    const submits = report.hits.filter((h) => h.eventName === 'form_submit')
    expect([...new Set(submits.map((h) => h.phase))]).toEqual(phases)
    expect(report.hits.every((h) => h.phase !== undefined)).toBe(true)
  }, 60_000)

  it.each(['none', 'gpc'])(
    'captures no after-consent phase under path %s',
    async (path) => {
      const raw = await runSession(runnable({ consent: { path } }), { evidenceDir: dir })
      expect(raw.errors).toEqual([])
      expect(kinds((await readManifest()).files)).toEqual([
        'before-consent.cookies.json',
        'before-consent.png',
        'end.cookies.json',
        'end.png',
        'video',
      ])
      expect(Object.keys(reportOf(raw).evidence!.cookies)).toEqual(['before-consent', 'end'])
    },
    60_000,
  )

  it('leaves a manifest for what it captured when the flow driver fails', async () => {
    await expect(
      runSession(runnable({ driver: './fixtures/drivers/throws.mjs' }), { evidenceDir: dir }),
    ).rejects.toThrow(/throws\.mjs: boom from the driver/)
    expect(kinds((await readManifest()).files)).toEqual([
      'before-consent.cookies.json',
      'before-consent.png',
      'video',
    ])
  }, 60_000)

  it('leaves the directory empty when the code is rejected, so the CLI can retry into it', async () => {
    const scenario = runnable(
      { container: { id: CONTAINER, environment: 2, authCodeEnv: 'GTM_AUTH_BAD' } },
      { GTM_AUTH_BAD: 'not-a-real-code' },
    )
    await expect(runSession(scenario, { evidenceDir: dir })).rejects.toThrow(/HTTP 403/)
    expect(await readdir(dir)).toEqual([])
  }, 60_000)

  it('reports neither evidence nor phases without the directory', async () => {
    const raw = await runSession(runnable({ steps: [submit], settleMs: 1500 }))
    expect(raw).not.toHaveProperty('evidence')
    expect(raw).not.toHaveProperty('phases')
    const written = JSON.parse(serialiseReport(reportOf(raw))) as { hits: object[] }
    expect(written).not.toHaveProperty('evidence')
    expect(written.hits.length).toBeGreaterThan(0)
    for (const hit of written.hits) expect(hit).not.toHaveProperty('phase')
  }, 60_000)
})

describe.skipIf(!enabled)(
  'a page carrying a second GTM container (needs GTM_AUTH_WNX8FFXW)',
  () => {
    const OTHER = 'GTM-NOTNAMED'
    let site: FixtureSite
    beforeAll(async () => {
      site = await startFixtureSite(CONTAINER, OTHER)
    })
    afterAll(() => site.close())

    it('instruments the container the scenario names and warns about the one it does not', async () => {
      const scenario = resolveScenario(
        parseScenario({
          name: 'second-container',
          startUrl: site.baseUrl + '/two-containers.html',
          container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
          settleMs: 1000,
        }),
        process.env,
      )
      const raw = await runSession(runnableFromEnv(scenario))
      expect(raw.debugBuildLoaded).toBe(true)
      // The named container reported; the other loaded its production build and said nothing.
      expect(raw.errors).toEqual([
        expect.stringContaining(`container ${OTHER} is on the page but the scenario does not name`),
      ])
      expect(raw.records.some((r) => r.key?.publicId === OTHER)).toBe(false)
      expect(raw.records.some((r) => r.key?.publicId === CONTAINER)).toBe(true)
    }, 60_000)

    it('names every container it expected when none of them is on the page', async () => {
      const scenario = resolveScenario(
        parseScenario({
          name: 'wrong-page',
          startUrl: site.baseUrl + '/page2.html',
          container: { id: 'GTM-ABSENT1', environment: 2, authCodeEnv: AUTH_ENV },
          settleMs: 200,
        }),
        process.env,
      )
      const raw = await runSession(runnableFromEnv(scenario))
      expect(raw.errors.join('\n')).toContain('the page never requested container GTM-ABSENT1')
      expect(raw.errors.join('\n')).toContain(site.baseUrl + '/page2.html')
    }, 60_000)
  },
)
