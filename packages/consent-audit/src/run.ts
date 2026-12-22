import { dirname, relative, resolve, sep } from 'node:path'
import {
  buildReport,
  ContainerLoadError,
  runSession,
  type RawSession,
  type RunnableScenario,
} from '@anthnyalxndr/gtm-preview/lib'
import type { Page } from 'playwright'
import { consentOf, contextOptionsFor, initScriptsFor } from './consent'
import { consentDriverContext, loadConsentDriver, runConsentDriver } from './driver'
import { LIVE_TIMEOUT_WARNING, checkBeforeDriver, labelHits } from './phases'
import { redactCodes, redactValue, unsafeCodeReason } from './redact'
import { MONITOR_MISSING, startSessionEvidence, type CapturedEvidence } from './session-evidence'
import { isoWithOffset } from './time'
import {
  ConsentAuditReportSchema,
  type ConsentAuditReport,
  type ConsentPath,
  type FailedStage,
} from './types'

export interface AuditOptions {
  /** A scenario whose codes came from environment variables (`runnableFromEnv`). */
  scenario: RunnableScenario
  path: ConsentPath
  /** The consent driver as the caller spelled it, for the report. `accept` and `decline` need it. */
  driver?: string
  /** Absolute path of that driver module. */
  driverPath?: string
  /** Where the evidence bundle goes. Created if missing, and must be empty. */
  evidenceDir: string
  /**
   * The directory the report will be written to. `evidence.dir` is recorded relative to it.
   * Defaults to the evidence directory's parent, where the command writes the report.
   */
  reportDir?: string
  headless?: boolean
  log?: (line: string) => void
}

/** The command was asked for something it cannot do; nothing was started. */
export class AuditUsageError extends Error {}

/**
 * Drive one gtm-preview session down a consent path and return the report, once the evidence
 * bundle is written. Every run that captured anything resolves with a report. One that ended
 * early has `failed` set to where it stopped and the reason as its first warning, and has no
 * `session` when gtm-preview returned none. It rejects only when nothing was written: a bad
 * argument or driver module, a code it cannot redact, a directory that is not empty, or a
 * failure before the first capture, which leaves the directory empty.
 */
export async function runAudit(opts: AuditOptions): Promise<ConsentAuditReport> {
  const { scenario, path, driver, driverPath, evidenceDir } = opts
  for (const container of scenario.containers) {
    const reason = unsafeCodeReason(container.authCode)
    if (reason) {
      throw new AuditUsageError(
        `the authorization code for ${container.id}${container.authCodeEnv ? ` in ${container.authCodeEnv}` : ''} cannot be redacted safely: ${reason}. Real codes are 22 letters, digits, "-" and "_"`,
      )
    }
  }
  const codes = scenario.containers.map((c) => c.authCode)
  const log = (line: string) => opts.log?.(redactCodes(line, codes))
  const clicksBanner = path === 'accept' || path === 'decline'
  if (clicksBanner && !(driver && driverPath)) {
    throw new AuditUsageError(`path ${path} needs --driver, a module that clicks the banner`)
  }
  if (!clicksBanner && (driver || driverPath)) {
    throw new AuditUsageError(`path ${path} clicks no banner, so it takes no driver`)
  }
  const consent = consentOf(path, driver)
  // Load the driver before anything is written so a bad module fails fast.
  const consentDriver = driverPath ? await loadConsentDriver(driverPath) : undefined
  const evidence = await startSessionEvidence({
    dir: evidenceDir,
    label: `${scenario.name}, consent path ${path}`,
  })
  const settle = async (page: Page) => {
    if (scenario.settleMs > 0) await page.waitForTimeout(scenario.settleMs)
  }

  const startedAt = new Date()
  // How far the run got, to name the stage a rejected session stopped in.
  let afterLoadDone = false
  // The click monitor was not running when the consent driver was about to click.
  let monitorMissing = false
  // The browser answered neither question whether it was, so it was counted as not running.
  let monitorTimedOut = false
  let beforeCloseStarted = false
  let raw: RawSession | undefined
  let captured: CapturedEvidence
  let failed: FailedStage | undefined
  let failure: string | undefined
  try {
    raw = await runSession(scenario, {
      headless: opts.headless ?? true,
      log,
      contextOptions: { ...contextOptionsFor(path), ...evidence.contextOptions },
      initScripts: initScriptsFor(path),
      onContext: (context) => evidence.attach(context),
      afterLoad: async (page, ctx) => {
        await settle(page)
        await evidence.capture('before-consent', page)
        if (consentDriver && driverPath) {
          // The monitor is set up as the page opens, while gtm-preview already navigates. Only
          // the choice needs it, so it is checked here, before the driver clicks anything.
          // Asked twice, as after a wait, so one long task of the page does not end the run. It
          // says the browser did not answer only when neither question got an answer.
          const answer = await checkBeforeDriver(() => evidence.monitorLive(page))
          if (answer !== 'live') {
            monitorMissing = true
            monitorTimedOut = answer === 'timed-out'
            throw new Error(MONITOR_MISSING)
          }
          log(`consent ${path}: ${driver}`)
          const consentCtx = consentDriverContext(ctx, (wait) => evidence.watchChoice(wait, page))
          await runConsentDriver(consentDriver, driverPath, page, consentCtx)
          evidence.consentDriverDone()
          await settle(page)
          await evidence.capture('after-consent', page)
        }
        afterLoadDone = true
      },
      beforeClose: (page) => {
        beforeCloseStarted = true
        return evidence.capture('end', page)
      },
    })
    captured = await evidence.finish()
    if (raw.failedHook) {
      failed = monitorMissing ? 'run' : raw.failedHook
      // gtm-preview names the hook; a missing monitor is not the hook's fault, so say it plainly.
      failure = monitorMissing ? MONITOR_MISSING : raw.errors[0]
    }
  } catch (err) {
    const message = redactCodes(err instanceof Error ? err.message : String(err), codes)
    const kept = await evidence.abandon(log)
    // Nothing was captured, so there is nothing for a report to explain.
    if (!kept) throw redactError(err, codes)
    captured = kept
    failed = stageOf(err, { afterLoadDone, beforeCloseStarted, hasDriver: !!scenario.driver })
    failure = message
  }

  const session = raw
    ? buildReport(raw, {
        scenario: { name: scenario.name, startUrl: scenario.startUrl },
        container: { id: scenario.container.id, environment: scenario.container.environment },
        hitPolicy: scenario.hits,
      })
    : undefined
  const warnings = [...captured.warnings]
  if (failed) {
    warnings.unshift(
      `The run ended early: ${failure}. The evidence covers only the phases captured before that.`,
      ...(monitorTimedOut ? [LIVE_TIMEOUT_WARNING] : []),
    )
  }
  const reportDir = resolve(opts.reportDir ?? dirname(resolve(evidenceDir)))
  const report: ConsentAuditReport = redactValue(
    {
      version: 1,
      site: { startUrl: scenario.startUrl, origin: new URL(scenario.startUrl).origin },
      scenario: scenario.name,
      container: scenario.container.id,
      environment: scenario.container.environment,
      startedAt: isoWithOffset(startedAt),
      finishedAt: isoWithOffset(new Date()),
      consent,
      phases: captured.phases,
      ...(failed ? { failed } : {}),
      hits: session ? labelHits(session.hits, captured.phases) : [],
      evidence: {
        dir: relative(reportDir, resolve(evidenceDir)).split(sep).join('/') || '.',
        manifest: captured.manifest,
        files: captured.files,
        omitted: captured.omitted,
        cookies: captured.cookies,
      },
      warnings,
      ...(session ? { session } : {}),
    },
    codes,
  )
  // Checked, not parsed: parsing would drop any field gtm-preview adds that its schema lacks.
  ConsentAuditReportSchema.parse(report)
  return report
}

/**
 * The stage a rejected session stopped in. gtm-preview rejects for a refused container, a failed
 * step or a failed flow driver; a scenario has steps or a driver, never both.
 */
function stageOf(
  err: unknown,
  at: { afterLoadDone: boolean; beforeCloseStarted: boolean; hasDriver: boolean },
): FailedStage {
  if (err instanceof ContainerLoadError) return 'container'
  if (at.afterLoadDone && !at.beforeCloseStarted) return at.hasDriver ? 'driver' : 'step'
  return 'run'
}

/** The same error with every code taken out of its message and stack. */
function redactError(err: unknown, codes: readonly string[]): unknown {
  if (!(err instanceof Error)) return new Error(redactCodes(String(err), codes))
  err.message = redactCodes(err.message, codes)
  if (err.stack) err.stack = redactCodes(err.stack, codes)
  return err
}
