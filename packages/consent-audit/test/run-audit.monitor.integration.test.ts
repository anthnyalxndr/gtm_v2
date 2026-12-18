import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseScenario, resolveScenario, runnableFromEnv } from '@anthnyalxndr/gtm-preview/lib'
import { chromium } from 'playwright'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runAudit } from '../src/run'
import { MONITOR_MISSING } from '../src/session-evidence'
import { ConsentAuditReportSchema } from '../src/types'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

// The click monitor is set up as gtm-preview opens the page, while it already navigates. Losing
// that race cannot be forced from outside, so the recorder here reports the monitor missing, as
// it does for a page it never set up (session-evidence.integration.test.ts covers that).
vi.mock('../src/session-evidence', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/session-evidence')>()
  return {
    ...real,
    startSessionEvidence: async (opts: Parameters<typeof real.startSessionEvidence>[0]) => {
      const recorder = await real.startSessionEvidence(opts)
      return { ...recorder, monitorLive: () => Promise.resolve('missing' as const) }
    },
  }
})

const enabled = existsSync(chromium.executablePath())
const here = fileURLToPath(new URL('.', import.meta.url))
const SLOW_BANNER_ACCEPT = join(here, 'fixtures/drivers/slow-banner-accept.mjs')

describe.skipIf(!enabled)('a run whose click monitor is missing (needs Chromium)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite()
  })
  afterAll(() => site.close())
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'consent-audit-monitor-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('ends before the consent driver clicks, as a failed run that must be repeated', async () => {
    const report = await runAudit({
      scenario: runnableFromEnv(
        resolveScenario(
          parseScenario({
            name: 'fixture',
            startUrl: site.baseUrl + '/slow-banner.html',
            container: { id: 'GTM-ABSENT1', environment: 2, authCodeEnv: 'NOT_A_CODE' },
            settleMs: 300,
          }),
          { NOT_A_CODE: 'not-a-real-code-0000' },
          here,
        ),
      ),
      path: 'accept',
      driver: SLOW_BANNER_ACCEPT,
      driverPath: SLOW_BANNER_ACCEPT,
      evidenceDir: dir,
    })
    expect(report.failed).toBe('run')
    expect(report.warnings[0]).toBe(
      `The run ended early: ${MONITOR_MISSING}. The evidence covers only the phases captured before that.`,
    )
    expect(report.phases.map((w) => w.phase)).toEqual(['before-consent'])
    // The driver never ran, so the banner was never clicked.
    expect(report.hits.every((h) => h.phase === 'before-consent')).toBe(true)
    expect(report.hits.map((h) => h.eventName)).not.toContain('after_click')
    expect((await readdir(dir)).some((f) => f.endsWith('before-consent.png'))).toBe(true)
    expect(ConsentAuditReportSchema.parse(report)).toEqual(report)
  }, 60_000)
})
