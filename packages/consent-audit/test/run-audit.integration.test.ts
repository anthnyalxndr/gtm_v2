import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseScenario, resolveScenario, runnableFromEnv } from '@anthnyalxndr/gtm-preview/lib'
import { chromium } from 'playwright'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { main } from '../src/cli/main'
import { MONITOR_LOST_WARNING, NO_CLICK_WARNING } from '../src/phases'
import { AuditUsageError, runAudit } from '../src/run'
import { MONITOR_MISSING } from '../src/session-evidence'
import {
  ConsentAuditReportSchema,
  EvidenceManifestSchema,
  type ConsentAuditReport,
  type ConsentPath,
} from '../src/types'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

// The fixture pages send vendor-shaped requests of their own, so a whole run can be checked
// without a container: nothing here needs a real authorization code. The same with GTM's real
// debug feed is in run-audit.container.integration.test.ts. CI has no Chromium.
const enabled = existsSync(chromium.executablePath())
const here = fileURLToPath(new URL('.', import.meta.url))
const fixture = (path: string) => join(here, path)
const SLOW_BANNER_ACCEPT = fixture('fixtures/drivers/slow-banner-accept.mjs')
const THROWS = fixture('fixtures/drivers/throws.mjs')

describe.skipIf(!enabled)('runAudit with no container (needs Chromium)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite()
  })
  afterAll(() => site.close())
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'consent-audit-run-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const scenario = (fields: Record<string, unknown> = {}, code = 'not-a-real-code-0000') =>
    runnableFromEnv(
      resolveScenario(
        parseScenario({
          name: 'fixture',
          startUrl: site.baseUrl + '/',
          container: { id: 'GTM-ABSENT1', environment: 2, authCodeEnv: 'NOT_A_CODE' },
          settleMs: 300,
          ...fields,
        }),
        { NOT_A_CODE: code },
        here,
      ),
    )
  const audit = (
    path: ConsentPath,
    fields: Record<string, unknown> = {},
    driverPath?: string,
  ): Promise<ConsentAuditReport> =>
    runAudit({
      scenario: scenario(fields),
      path,
      ...(driverPath ? { driver: driverPath, driverPath } : {}),
      evidenceDir: dir,
    })
  const manifest = async () =>
    EvidenceManifestSchema.parse(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')))
  /** File names without the timestamp, and every video as one name. */
  const manifestKinds = async () =>
    (await manifest()).files
      .map(({ path }) =>
        path.endsWith('.webm') ? 'video' : path.replace(/^\d{8}T\d{6}\.\d{3}Z-/, ''),
      )
      .sort()
  const threePhases = [
    'after-consent.cookies.json',
    'after-consent.png',
    'before-consent.cookies.json',
    'before-consent.png',
    'end.cookies.json',
    'end.png',
    'video',
  ]

  it('counts a hit as before-consent until the click lands, however long the banner takes', async () => {
    const report = await audit(
      'accept',
      { startUrl: site.baseUrl + '/slow-banner.html', driver: './fixtures/drivers/flow-ping.mjs' },
      SLOW_BANNER_ACCEPT,
    )
    expect(ConsentAuditReportSchema.parse(report)).toEqual(report)
    expect(report.warnings).toEqual([])
    expect(await manifestKinds()).toEqual(threePhases)
    expect(report.hits.map((h) => [h.eventName, h.phase])).toEqual([
      ['on_load', 'before-consent'],
      ['while_sliding', 'before-consent'],
      ['after_click', 'after-consent'],
      ['flow', 'end'],
    ])
    expect(report.phases.map((p) => p.phase)).toEqual(['before-consent', 'after-consent', 'end'])
    expect(Object.keys(report.evidence.cookies)).toEqual(['before-consent', 'after-consent', 'end'])
    expect(report.consent).toEqual({ path: 'accept', driver: SLOW_BANNER_ACCEPT, gpc: false })
    const written = await manifest()
    // The directory is relative to where the report goes, by default the directory's parent.
    expect(report.evidence).toMatchObject({ dir: basename(dir), files: written.files, omitted: [] })
    const body = await readFile(join(dir, 'manifest.json'))
    expect(report.evidence.manifest).toEqual({
      path: 'manifest.json',
      bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
    })
    expect(written.label).toBe('fixture, consent path accept')
    expect(written.chromiumVersion).toMatch(/^\d+\./)
    expect((await readdir(dir)).sort()).toEqual(
      [...written.files.map((f) => f.path), 'manifest.json'].sort(),
    )
    // The session is gtm-preview's own report; its hits are the same, without phases.
    expect(report.session!.hits.map((h) => h.eventName)).toEqual(
      report.hits.map((h) => h.eventName),
    )
    expect(report.session!.hits[0]).not.toHaveProperty('phase')
  }, 60_000)

  it('writes no after-consent phase when no consent driver runs', async () => {
    const report = await audit('none')
    expect(await manifestKinds()).toEqual([
      'before-consent.cookies.json',
      'before-consent.png',
      'end.cookies.json',
      'end.png',
      'video',
    ])
    expect(report.phases.map((w) => w.phase)).toEqual(['before-consent', 'end'])
    expect(report.warnings).toEqual([])
    expect(report.hits.length).toBeGreaterThan(0)
    expect(report.hits.every((h) => h.phase === 'before-consent' || h.phase === 'end')).toBe(true)
  }, 60_000)

  it('warns that the choice time is unknown when the consent driver clicks nothing', async () => {
    const noClick = fixture('fixtures/drivers/no-click.mjs')
    const report = await audit('decline', { startUrl: site.baseUrl + '/slow-banner.html' }, noClick)
    expect(report.warnings).toEqual([NO_CLICK_WARNING])
    expect(report.phases.map((w) => w.phase)).toEqual(['before-consent', 'after-consent', 'end'])
  }, 60_000)

  it('reports a flow driver that fails, with what it captured and no session', async () => {
    const report = await audit('none', { driver: './fixtures/drivers/throws.mjs' })
    expect(report.failed).toBe('driver')
    expect(report).not.toHaveProperty('session')
    expect(report.hits).toEqual([])
    expect(report.warnings[0]).toMatch(
      /^The run ended early: .*throws\.mjs: boom from the driver\. The evidence covers only/,
    )
    expect(report.phases.map((w) => w.phase)).toEqual(['before-consent'])
    expect(Object.keys(report.evidence.cookies)).toEqual(['before-consent'])
    expect(await manifestKinds()).toEqual([
      'before-consent.cookies.json',
      'before-consent.png',
      'video',
    ])
    expect(report.evidence.files).toEqual((await manifest()).files)
    expect(ConsentAuditReportSchema.parse(report)).toEqual(report)
  }, 60_000)

  it('reports a step that fails, naming the step stage', async () => {
    const report = await audit('none', {
      steps: [{ kind: 'waitForEvent', event: 'never_sent', timeoutMs: 300 }],
    })
    expect(report.failed).toBe('step')
    expect(report).not.toHaveProperty('session')
    expect(report.warnings[0]).toMatch(/^The run ended early: .*never_sent/)
    expect(await manifestKinds()).toEqual([
      'before-consent.cookies.json',
      'before-consent.png',
      'video',
    ])
  }, 60_000)

  it('refuses a code it could not redact safely, before writing anything', async () => {
    const run = (code: string) =>
      runAudit({ scenario: scenario({}, code), path: 'none', evidenceDir: dir })
    await expect(run('not-a-real-code')).rejects.toThrow(AuditUsageError)
    await expect(run('not-a-real-code')).rejects.toThrow(
      /code for GTM-ABSENT1 in NOT_A_CODE cannot be redacted safely: it is 15 characters/,
    )
    await expect(run('not a real code, spaced')).rejects.toThrow(/cannot be redacted safely/)
    const error = await run('short').catch((err: Error) => err)
    expect(String(error)).not.toContain('short')
    expect(await readdir(dir)).toEqual([])
  })

  it('ends a run whose page erased the click monitor before the consent choice', async () => {
    const report = await audit(
      'accept',
      { startUrl: site.baseUrl + '/rewrites.html' },
      fixture('fixtures/drivers/cta.mjs'),
    )
    expect(report.failed).toBe('run')
    expect(report.warnings[0]).toBe(
      `The run ended early: ${MONITOR_MISSING}. The evidence covers only the phases captured before that.`,
    )
    expect(report.phases.map((w) => w.phase)).toEqual(['before-consent'])
  }, 60_000)

  it('warns when the page erases the click monitor during the consent wait', async () => {
    const report = await audit(
      'accept',
      { startUrl: site.baseUrl + '/slow-banner.html' },
      fixture('fixtures/drivers/erase-between-clicks.mjs'),
    )
    expect(report).not.toHaveProperty('failed')
    // The page interfered, so the reader is told; the healed monitor still saw both clicks.
    expect(report.warnings).toEqual([
      MONITOR_LOST_WARNING,
      expect.stringMatching(/2 clicks.*\(2 ordinary, 0 made by a script\)/),
    ])
    expect(report.phases.map((w) => w.phase)).toEqual(['before-consent', 'after-consent', 'end'])
  }, 60_000)

  it('reports a consent driver that fails as a run that ended early, with what it captured', async () => {
    const report = await audit('accept', {}, THROWS)
    expect(report.failed).toBe('afterLoad')
    expect(report.session!.failedHook).toBe('afterLoad')
    expect(report.warnings[0]).toMatch(
      /^The run ended early: .*consent driver .*throws\.mjs: boom from the driver\. The evidence covers only/,
    )
    expect(report.phases).toEqual([{ phase: 'before-consent', until: expect.any(Number) }])
    expect(await manifestKinds()).toEqual([
      'before-consent.cookies.json',
      'before-consent.png',
      'video',
    ])
    expect(ConsentAuditReportSchema.parse(report)).toEqual(report)
  }, 60_000)

  it('leaves the directory empty when the container is rejected, so the command can be rerun', async () => {
    const container = { id: 'GTM-FIXTURE', environment: 2, authCodeEnv: 'NOT_A_CODE' }
    await expect(audit('none', { container })).rejects.toThrow(
      /GTM-FIXTURE env-2 returned HTTP 4\d\d/,
    )
    expect(await readdir(dir)).toEqual([])
  }, 60_000)

  it('sends Global Privacy Control on every request and to every page, clicking nothing', async () => {
    const before = site.requests.length
    const report = await audit('gpc', {
      startUrl: site.baseUrl + '/cookiebot.html',
      steps: [
        { kind: 'click', selector: '#next' },
        { kind: 'wait', ms: 500 },
      ],
    })
    const seen = site.requests.slice(before)
    // The document, an image, a script's fetch, and a second document after a navigation.
    const count = (path: string) => seen.filter((r) => r.path === path).length
    expect(count('/cookiebot.html')).toBe(1)
    expect(count('/pixel.png')).toBe(1)
    expect(count('/page2.html')).toBe(2)
    expect(seen.filter((r) => r.headers['sec-gpc'] !== '1')).toEqual([])
    expect(gpcSeenByPages(report)).toEqual([true, true])
    expect(report.consent).toEqual({ path: 'gpc', gpc: true })
    expect(report.phases.map((w) => w.phase)).toEqual(['before-consent', 'end'])
  }, 60_000)

  it('sends no signal and clicks nothing on path none', async () => {
    const before = site.requests.length
    const report = await audit('none', { startUrl: site.baseUrl + '/cookiebot.html' })
    expect(site.requests.slice(before).filter((r) => 'sec-gpc' in r.headers)).toEqual([])
    expect(gpcSeenByPages(report)).toEqual([false])
    expect(report.consent).toEqual({ path: 'none', gpc: false })
  }, 60_000)

  it('redacts the code of every container the scenario names, not only the primary one', async () => {
    const codes = {
      PRIMARY_CODE: 'primary-code-not-a-real-one',
      SECOND_CODE: 'second-code-not-a-real-one',
    }
    const both = runnableFromEnv(
      resolveScenario(
        parseScenario({
          name: 'two codes',
          startUrl: site.baseUrl + '/',
          container: { id: 'GTM-ABSENT1', environment: 2, authCodeEnv: 'PRIMARY_CODE' },
          alsoInstrument: [{ id: 'GTM-ABSENT2', environment: 2, authCodeEnv: 'SECOND_CODE' }],
          settleMs: 300,
          // A page that leaks both codes into the dataLayer, which the session report copies.
          steps: [
            { kind: 'push', data: { event: 'leak', a: codes.PRIMARY_CODE, b: codes.SECOND_CODE } },
          ],
        }),
        codes,
        here,
      ),
    )
    const lines: string[] = []
    const report = await runAudit({
      scenario: both,
      path: 'none',
      evidenceDir: dir,
      log: (l) => lines.push(l),
    })
    const text = JSON.stringify(report) + lines.join('\n')
    expect(text).not.toContain(codes.PRIMARY_CODE)
    expect(text).not.toContain(codes.SECOND_CODE)
    const leak = report.session!.dataLayerPushes.find(
      (p) => (p.value as { event?: string }).event === 'leak',
    )
    expect(leak?.value).toEqual({ event: 'leak', a: '<redacted>', b: '<redacted>' })
  }, 60_000)

  it('refuses an evidence directory that is not empty, before opening a browser', async () => {
    await writeFile(join(dir, 'old.png'), 'old')
    await expect(audit('none')).rejects.toThrow(/not empty/)
    expect(await readdir(dir)).toEqual(['old.png'])
  })

  it('refuses a banner path without a driver and a driver on a path without a banner', async () => {
    await expect(audit('accept')).rejects.toThrow(AuditUsageError)
    await expect(audit('gpc', {}, SLOW_BANNER_ACCEPT)).rejects.toThrow(/clicks no banner/)
    expect(await readdir(dir)).toEqual([])
  })
})

/** What each page read from navigator.globalPrivacyControl in its first script. */
function gpcSeenByPages(report: ConsentAuditReport): unknown[] {
  return report.session!.dataLayerPushes.flatMap((p) => {
    const v = p.value as Record<string, unknown>
    return v && typeof v === 'object' && 'global_privacy_control' in v
      ? [v.global_privacy_control]
      : []
  })
}

describe.skipIf(!enabled)('consent-audit run (needs Chromium)', () => {
  let site: FixtureSite
  let work: string
  beforeAll(async () => {
    site = await startFixtureSite()
  })
  afterAll(() => site.close())
  beforeEach(async () => {
    work = await mkdtemp(join(tmpdir(), 'consent-audit-cli-'))
    await writeFile(
      join(work, 'scenario.json'),
      JSON.stringify({
        name: 'cli',
        startUrl: site.baseUrl + '/slow-banner.html',
        container: { id: 'GTM-ABSENT1', environment: 2, authCodeEnv: 'FIXTURE_CODE' },
        settleMs: 300,
      }),
    )
  })
  afterEach(() => rm(work, { recursive: true, force: true }))

  const cli = async (
    argv: string[],
    env: Record<string, string> = { FIXTURE_CODE: 'fixture-code-not-a-real-one' },
  ) => {
    const out: string[] = []
    const err: string[] = []
    const code = await main(argv, {
      env,
      cwd: work,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }

  it('runs a scenario on a path and writes the report beside the evidence directory', async () => {
    const { code, out, err } = await cli([
      'run',
      'scenario.json',
      '--path',
      'accept',
      '--driver',
      SLOW_BANNER_ACCEPT,
      '--evidence',
      'ev',
    ])
    expect(err.split('\n').filter((l) => l.startsWith('consent-audit:'))).toEqual([])
    expect(code).toBe(0)
    const report = ConsentAuditReportSchema.parse(
      JSON.parse(await readFile(join(work, 'ev.report.json'), 'utf8')),
    )
    expect(report.evidence.dir).toBe('ev')
    expect(report.consent.path).toBe('accept')
    expect(report.startedAt).toMatch(/[+-]\d{2}:\d{2}$/)
    expect(out).toMatch(
      /consent path accept \(driver .*slow-banner-accept\.mjs\), container GTM-ABSENT1 env-2/,
    )
    expect(out).toMatch(/hits: 2 before-consent, 1 after-consent, 0 end/)
    expect(out).toContain(`report written to ${join(work, 'ev.report.json')}`)
  }, 60_000)

  it('names the report after the evidence folder when given --evidence .', async () => {
    const ev = join(work, 'ev')
    await mkdir(ev)
    const out: string[] = []
    const code = await main(['run', '../scenario.json', '--path', 'none', '--evidence', '.'], {
      env: { FIXTURE_CODE: 'fixture-code-not-a-real-one' },
      cwd: ev,
      out: (l) => out.push(l),
      err: () => {},
    })
    expect(code).toBe(0)
    const report = ConsentAuditReportSchema.parse(
      JSON.parse(await readFile(join(work, 'ev.report.json'), 'utf8')),
    )
    expect(report.evidence.dir).toBe('ev')
    expect(await readdir(ev)).toContain('manifest.json')
  }, 60_000)

  it('exits 1 with a report when the run ends early', async () => {
    await writeFile(
      join(work, 'throws.json'),
      JSON.stringify({
        name: 'cli',
        startUrl: site.baseUrl + '/',
        container: { id: 'GTM-ABSENT1', environment: 2, authCodeEnv: 'FIXTURE_CODE' },
        settleMs: 300,
        driver: THROWS,
      }),
    )
    const { code, err } = await cli(['run', 'throws.json', '--path', 'none', '--evidence', 'ev'])
    expect(code).toBe(1)
    expect(err).not.toMatch(/^consent-audit:/m)
    const report = ConsentAuditReportSchema.parse(
      JSON.parse(await readFile(join(work, 'ev.report.json'), 'utf8')),
    )
    expect(report.failed).toBe('driver')
    expect(report.warnings[0]).toMatch(/^The run ended early/)
  }, 60_000)

  it('exits 2 and writes no report when the run fails before capturing anything', async () => {
    await writeFile(
      join(work, 'rejected.json'),
      JSON.stringify({
        name: 'cli',
        startUrl: site.baseUrl + '/',
        container: { id: 'GTM-FIXTURE', environment: 2, authCodeEnv: 'FIXTURE_CODE' },
      }),
    )
    const { code, err } = await cli(['run', 'rejected.json', '--path', 'none', '--evidence', 'ev'])
    expect(code).toBe(2)
    expect(err).toMatch(/GTM-FIXTURE env-2 returned HTTP 4\d\d/)
    expect((await readdir(work)).sort()).toEqual(['ev', 'rejected.json', 'scenario.json'])
    expect(await readdir(join(work, 'ev'))).toEqual([])
  }, 60_000)

  it('exits 2 without the code the scenario names, and writes nothing', async () => {
    const { code, err } = await cli(
      ['run', 'scenario.json', '--path', 'none', '--evidence', 'ev'],
      {},
    )
    expect(code).toBe(2)
    expect(err).toMatch(/FIXTURE_CODE is not set/)
    expect(await readdir(work)).toEqual(['scenario.json'])
  })

  it('exits 2 for a report path inside the evidence directory', async () => {
    const { code, err } = await cli([
      'run',
      'scenario.json',
      '--path',
      'none',
      '--evidence',
      'ev',
      '--out',
      'ev/report.json',
    ])
    expect(code).toBe(2)
    expect(err).toMatch(/--out must not be inside --evidence/)
  })

  it('exits 2 with the usage for a banner path without a driver', async () => {
    const { code, err } = await cli([
      'run',
      'scenario.json',
      '--path',
      'accept',
      '--evidence',
      'ev',
    ])
    expect(code).toBe(2)
    expect(err).toMatch(/needs --driver/)
    expect(err).toMatch(/^Usage: consent-audit run/m)
  })
})
