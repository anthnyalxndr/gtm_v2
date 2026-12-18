import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseScenario, resolveScenario, runnableFromEnv } from '@anthnyalxndr/gtm-preview/lib'
import { chromium } from 'playwright'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_TIMEOUT_WARNING } from '../src/phases'
import { runAudit } from '../src/run'
import { MONITOR_MISSING } from '../src/session-evidence'
import { ConsentAuditReportSchema } from '../src/types'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'
import { silenceCdp } from './silent-cdp'

// The recorder's CDP sessions leave `Runtime.evaluate` unanswered, as when the page's renderer is
// busy or paused, so the check before the consent driver gets no answer about the click monitor.
// `state.silent` says which of those calls, counted from 1, go unanswered.
const state = vi.hoisted(() => ({
  calls: 0,
  silent: ((): boolean => true) as (call: number) => boolean,
}))
vi.mock('../src/session-evidence', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/session-evidence')>()
  return {
    ...real,
    startSessionEvidence: async (opts: Parameters<typeof real.startSessionEvidence>[0]) => {
      const recorder = await real.startSessionEvidence(opts)
      return {
        ...recorder,
        attach: (context: Parameters<typeof recorder.attach>[0]) => {
          silenceCdp(context, 'Runtime.evaluate', () => state.silent(++state.calls))
          return recorder.attach(context)
        },
      }
    },
  }
})

const enabled = existsSync(chromium.executablePath())
const here = fileURLToPath(new URL('.', import.meta.url))
const SLOW_BANNER_ACCEPT = join(here, 'fixtures/drivers/slow-banner-accept.mjs')

describe.skipIf(!enabled)(
  'a run whose browser does not answer about the monitor (needs Chromium)',
  () => {
    let site: FixtureSite
    beforeAll(async () => {
      site = await startFixtureSite()
    })
    afterAll(() => site.close())
    let dir: string
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'consent-audit-monitor-timeout-'))
      state.calls = 0
      state.silent = () => true
    })
    afterEach(() => rm(dir, { recursive: true, force: true }))
    const audit = () =>
      runAudit({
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

    it('ends before the consent driver clicks, and says the browser did not answer', async () => {
      const report = await audit()
      expect(report.failed).toBe('run')
      expect(report.warnings.slice(0, 2)).toEqual([
        `The run ended early: ${MONITOR_MISSING}. The evidence covers only the phases captured before that.`,
        LIVE_TIMEOUT_WARNING,
      ])
      expect(report.phases.map((w) => w.phase)).toEqual(['before-consent'])
      expect(report.hits.map((h) => h.eventName)).not.toContain('after_click')
      expect(ConsentAuditReportSchema.parse(report)).toEqual(report)
    }, 60_000)

    it('asks again when the first check before the driver gets no answer', async () => {
      // One long task at that moment must not end the run: only the first check goes unanswered.
      state.silent = (call) => call === 1
      const report = await audit()
      expect(report.failed).toBeUndefined()
      expect(report.warnings).toEqual([])
      expect(report.phases.map((w) => w.phase)).toEqual(['before-consent', 'after-consent', 'end'])
    }, 60_000)
  },
)
