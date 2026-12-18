import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseScenario, resolveScenario, runnableFromEnv } from '@anthnyalxndr/gtm-preview/lib'
import { chromium } from 'playwright'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { main } from '../src/cli/main'
import { runAudit } from '../src/run'
import {
  ConsentAuditReportSchema,
  EvidenceManifestSchema,
  type ConsentAuditReport,
  type ConsentPath,
} from '../src/types'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

// Ported from gtm-preview's run-session integration test on the PR 90 branch. The test container
// GTM-WNX8FFXW and the fixture site are the only targets. The code is read from the environment
// and never printed: give it to the test process as GTM_AUTH_WNX8FFXW.
const CONTAINER = 'GTM-WNX8FFXW'
const AUTH_ENV = 'GTM_AUTH_WNX8FFXW'
const enabled = Boolean(process.env[AUTH_ENV]) && existsSync(chromium.executablePath())
const here = fileURLToPath(new URL('.', import.meta.url))
const ACCEPT = join(here, '../scenarios/flows/consent/cookiebot-accept.mjs')
const DECLINE = join(here, '../scenarios/flows/consent/cookiebot-decline.mjs')

/** File names without the timestamp, and every video as one name. */
const kinds = (files: { path: string }[]) =>
  files
    .map(({ path }) =>
      path.endsWith('.webm') ? 'video' : path.replace(/^\d{8}T\d{6}\.\d{3}Z-/, ''),
    )
    .sort()

describe.skipIf(!enabled)('consent paths on a Cookiebot banner (needs GTM_AUTH_WNX8FFXW)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite(CONTAINER)
  })
  afterAll(() => site.close())
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'consent-audit-container-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const audit = (path: ConsentPath, fields: Record<string, unknown> = {}, driverPath?: string) =>
    runAudit({
      scenario: runnableFromEnv(
        resolveScenario(
          parseScenario({
            name: 'consent',
            startUrl: site.baseUrl + '/cookiebot.html',
            container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
            settleMs: 500,
            ...fields,
          }),
          process.env,
          here,
        ),
      ),
      path,
      ...(driverPath ? { driver: driverPath, driverPath } : {}),
      evidenceDir: dir,
    })
  const ctaSteps = [
    { kind: 'click', selector: '#cta' },
    { kind: 'waitForEvent', event: 'cta_click' },
  ]
  const consentAt = (report: ConsentAuditReport, name: string) =>
    report.session!.events.find((e) => e.eventName === name)?.consent
  /** What each page read from navigator.globalPrivacyControl in its first script. */
  const gpcSeenByPages = (report: ConsentAuditReport) =>
    report.session!.dataLayerPushes.flatMap((p) => {
      const v = p.value as Record<string, unknown>
      return v && typeof v === 'object' && 'global_privacy_control' in v
        ? [v.global_privacy_control]
        : []
    })

  it('accepts before the steps run, so the first flow event sees consent granted', async () => {
    const report = await audit('accept', { steps: ctaSteps }, ACCEPT)
    expect(report.session!.errors).toEqual([])
    expect(report.session!.container.debugBuildLoaded).toBe(true)
    expect(report.warnings).toEqual([])
    expect(report.consent).toEqual({ path: 'accept', driver: ACCEPT, gpc: false })
    expect(consentAt(report, 'gtm.js')).toMatchObject({
      ad_storage: false,
      analytics_storage: false,
    })
    expect(consentAt(report, 'cta_click')).toMatchObject({
      ad_storage: true,
      analytics_storage: true,
    })
    expect(report.phases.map((p) => p.phase)).toEqual(['before-consent', 'after-consent', 'end'])
  }, 60_000)

  it('waits for the update the click causes when the page pushed one while loading', async () => {
    const report = await audit(
      'accept',
      { startUrl: site.baseUrl + '/cookiebot.html?update-on-load', steps: ctaSteps },
      ACCEPT,
    )
    expect(report.session!.errors).toEqual([])
    // Had the load-time update ended the wait, the click on #cta would beat Cookiebot's delayed
    // update and the flow event would still see consent denied.
    expect(consentAt(report, 'cta_click')).toMatchObject({
      ad_storage: true,
      analytics_storage: true,
    })
  }, 60_000)

  it('declines before a separately recorded flow driver runs', async () => {
    const report = await audit('decline', { driver: './fixtures/drivers/cta.mjs' }, DECLINE)
    expect(report.session!.errors).toEqual([])
    expect(report.consent).toEqual({ path: 'decline', driver: DECLINE, gpc: false })
    expect(consentAt(report, 'cta_click')).toMatchObject({
      ad_storage: false,
      analytics_storage: false,
    })
  }, 60_000)

  it('sends Global Privacy Control to every request and page, clicking nothing', async () => {
    const before = site.requests.length
    const report = await audit('gpc', {
      steps: [
        ...ctaSteps,
        { kind: 'click', selector: '#next' },
        { kind: 'waitForEvent', event: 'page2_ready' },
      ],
    })
    expect(report.session!.errors).toEqual([])
    expect(site.requests.slice(before).filter((r) => r.headers['sec-gpc'] !== '1')).toEqual([])
    expect(gpcSeenByPages(report)).toEqual([true, true])
    expect(consentAt(report, 'cta_click')).toMatchObject({ ad_storage: false })
    expect(report.consent).toEqual({ path: 'gpc', gpc: true })
  }, 60_000)

  it('sends no signal and clicks nothing on path none', async () => {
    const before = site.requests.length
    const report = await audit('none', { steps: ctaSteps })
    expect(site.requests.slice(before).filter((r) => 'sec-gpc' in r.headers)).toEqual([])
    expect(gpcSeenByPages(report)).toEqual([false])
    expect(report.consent).toEqual({ path: 'none', gpc: false })
  }, 60_000)

  it('ends the run early when the consent driver fails', async () => {
    const report = await audit(
      'accept',
      { steps: ctaSteps },
      join(here, 'fixtures/drivers/throws.mjs'),
    )
    expect(report.session!.failedHook).toBe('afterLoad')
    expect(report.session!.errors[0]).toMatch(/throws\.mjs: boom from the driver/)
    expect(report.session!.events.some((e) => e.eventName === 'cta_click')).toBe(false)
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
    dir = await mkdtemp(join(tmpdir(), 'consent-audit-container-evidence-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const audit = (
    path: ConsentPath,
    fields: Record<string, unknown>,
    driverPath?: string,
    env: Record<string, string | undefined> = process.env,
  ) =>
    runAudit({
      scenario: runnableFromEnv(
        resolveScenario(
          parseScenario({
            name: 'evidence',
            startUrl: site.baseUrl + '/cookiebot.html',
            container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
            settleMs: 500,
            ...fields,
          }),
          env,
          here,
        ),
      ),
      path,
      ...(driverPath ? { driver: driverPath, driverPath } : {}),
      evidenceDir: dir,
    })
  const readManifest = async () =>
    EvidenceManifestSchema.parse(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')))
  const submit = { kind: 'push', data: { event: 'form_submit', form_id: 'contact' } }

  it('captures three phases when a consent driver runs, and tells hits apart by the click', async () => {
    const report = await audit(
      'accept',
      {
        steps: [submit, { kind: 'waitForEvent', event: 'form_submit', count: 3 }],
        settleMs: 1500,
      },
      join(here, 'fixtures/drivers/hit-then-accept.mjs'),
    )
    expect(report.session!.errors).toEqual([])
    expect(report.warnings).toEqual([])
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

    expect(ConsentAuditReportSchema.parse(report)).toEqual(report)
    expect(report.evidence).toMatchObject({
      dir: basename(dir),
      manifest: { path: 'manifest.json' },
      files: manifest.files,
      omitted: [],
    })
    const phases = ['before-consent', 'after-consent', 'end'] as const
    for (const phase of phases) {
      const file = manifest.files.find((f) => f.path.endsWith(`-${phase}.cookies.json`))!
      expect(report.evidence.cookies[phase]).toEqual(
        JSON.parse(await readFile(join(dir, file.path), 'utf8')),
      )
    }
    const submits = report.hits.filter((h) => h.eventName === 'form_submit')
    expect([...new Set(submits.map((h) => h.phase))]).toEqual(phases)
    expect(report.hits.every((h) => h.phase !== null)).toBe(true)
  }, 60_000)

  it.each(['none', 'gpc'] as const)(
    'captures no after-consent phase under path %s',
    async (path) => {
      const report = await audit(path, {})
      expect(report.session!.errors).toEqual([])
      expect(kinds((await readManifest()).files)).toEqual([
        'before-consent.cookies.json',
        'before-consent.png',
        'end.cookies.json',
        'end.png',
        'video',
      ])
      expect(Object.keys(report.evidence.cookies)).toEqual(['before-consent', 'end'])
    },
    60_000,
  )

  it('reports what it captured when the flow driver fails', async () => {
    const report = await audit('none', { driver: './fixtures/drivers/throws.mjs' })
    expect(report.failed).toBe('driver')
    expect(report).not.toHaveProperty('session')
    expect(report.warnings[0]).toMatch(/^The run ended early: .*throws\.mjs: boom from the driver/)
    expect(kinds((await readManifest()).files)).toEqual([
      'before-consent.cookies.json',
      'before-consent.png',
      'video',
    ])
  }, 60_000)

  it('leaves the directory empty when the code is rejected, so the command can be rerun', async () => {
    const run = audit(
      'none',
      { container: { id: CONTAINER, environment: 2, authCodeEnv: 'GTM_AUTH_BAD' } },
      undefined,
      // The shape of a real code, so redaction accepts it and GTM is the one to refuse it.
      { GTM_AUTH_BAD: 'not-a-real-code-000000' },
    )
    await expect(run).rejects.toThrow(/HTTP 403/)
    expect(await readdir(dir)).toEqual([])
  }, 60_000)
})

describe.skipIf(!enabled)(
  'consent-audit run against the test container (needs GTM_AUTH_WNX8FFXW)',
  () => {
    let site: FixtureSite
    let work: string
    beforeAll(async () => {
      site = await startFixtureSite(CONTAINER)
    })
    afterAll(() => site.close())
    beforeEach(async () => {
      work = await mkdtemp(join(tmpdir(), 'consent-audit-container-cli-'))
    })
    afterEach(() => rm(work, { recursive: true, force: true }))

    it('writes the code nowhere: not in the report, the bundle or the output', async () => {
      const code = process.env[AUTH_ENV]!
      await writeFile(
        join(work, 'scenario.json'),
        JSON.stringify({
          name: 'no code anywhere',
          startUrl: site.baseUrl + '/cookiebot.html',
          container: { id: CONTAINER, environment: 2, authCodeEnv: AUTH_ENV },
          settleMs: 500,
          // The test container sends a GA4 hit for form_submit, so the report has hits to check.
          steps: [
            { kind: 'push', data: { event: 'form_submit', form_id: 'contact' } },
            { kind: 'waitForEvent', event: 'form_submit' },
          ],
        }),
      )
      const lines: string[] = []
      const exit = await main(
        ['run', 'scenario.json', '--path', 'accept', '--driver', ACCEPT, '--evidence', 'ev'],
        { env: process.env, cwd: work, out: (l) => lines.push(l), err: (l) => lines.push(l) },
      )
      expect(exit).toBe(0)
      const report = ConsentAuditReportSchema.parse(
        JSON.parse(await readFile(join(work, 'ev.report.json'), 'utf8')),
      )
      expect(report.session!.container.debugBuildLoaded).toBe(true)
      expect(report.hits.length).toBeGreaterThan(0)
      const needle = Buffer.from(code)
      const encoded = Buffer.from(encodeURIComponent(code))
      const files = await readdir(work, { recursive: true, withFileTypes: true })
      const leaking: string[] = []
      for (const file of files.filter((f) => f.isFile())) {
        const body = await readFile(join(file.parentPath, file.name))
        if (body.includes(needle) || body.includes(encoded)) leaking.push(file.name)
      }
      // Names only: the code itself must not reach a failure message either.
      expect(leaking).toEqual([])
      expect(lines.some((l) => l.includes(code))).toBe(false)
      expect(files.filter((f) => f.isFile()).length).toBeGreaterThanOrEqual(9)
    }, 60_000)
  },
)
