import {
  buildReport,
  runSession,
  type RawSession,
  type RunnableScenario,
} from '@anthnyalxndr/gtm-preview/lib'
import type { Page } from 'playwright'
import { consentOf, contextOptionsFor, initScriptsFor } from './consent'
import { consentDriverContext, loadConsentDriver, runConsentDriver } from './driver'
import { labelHits } from './phases'
import { redactCodes, redactValue } from './redact'
import { startSessionEvidence } from './session-evidence'
import { isoWithOffset } from './time'
import { ConsentAuditReportSchema, type ConsentAuditReport, type ConsentPath } from './types'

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
  headless?: boolean
  log?: (line: string) => void
}

/** The command was asked for something it cannot do; nothing was started. */
export class AuditUsageError extends Error {}

/**
 * Drive one gtm-preview session down a consent path and return the report. The evidence bundle
 * is written to `evidenceDir` by the time this resolves. A run that a hook ended early still
 * resolves: its report has `session.failedHook` set and a warning saying so. A rejected container,
 * a failed step or a failed flow driver rejects, after writing the manifest for what was captured.
 */
export async function runAudit(opts: AuditOptions): Promise<ConsentAuditReport> {
  const { scenario, path, driver, driverPath, evidenceDir } = opts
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
  let raw: RawSession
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
        if (!consentDriver || !driverPath) return
        log(`consent ${path}: ${driver}`)
        const consentCtx = consentDriverContext(ctx, evidence.watchChoice)
        await runConsentDriver(consentDriver, driverPath, page, consentCtx)
        evidence.consentDriverDone()
        await settle(page)
        await evidence.capture('after-consent', page)
      },
      beforeClose: (page) => evidence.capture('end', page),
    })
  } catch (err) {
    await evidence.abandon(log)
    throw redactError(err, codes)
  }

  const captured = await evidence.finish()
  const session = buildReport(raw, {
    scenario: { name: scenario.name, startUrl: scenario.startUrl },
    container: { id: scenario.container.id, environment: scenario.container.environment },
    hitPolicy: scenario.hits,
  })
  const warnings = [...captured.warnings]
  if (session.failedHook) {
    warnings.unshift(
      `The run ended early: ${session.errors[0]}. The evidence covers only the phases captured before that.`,
    )
  }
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
      hits: labelHits(session.hits, captured.phases),
      evidence: captured.evidence,
      warnings,
      session,
    },
    codes,
  )
  // Checked, not parsed: parsing would drop any field gtm-preview adds that its schema lacks.
  ConsentAuditReportSchema.parse(report)
  return report
}

/** The same error with every code taken out of its message and stack. */
function redactError(err: unknown, codes: readonly string[]): unknown {
  if (!(err instanceof Error)) return new Error(redactCodes(String(err), codes))
  err.message = redactCodes(err.message, codes)
  if (err.stack) err.stack = redactCodes(err.stack, codes)
  return err
}
