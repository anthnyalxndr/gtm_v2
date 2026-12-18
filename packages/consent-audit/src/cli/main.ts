import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { loadScenario, runnableFromEnv, ScenarioError } from '@anthnyalxndr/gtm-preview/lib'
import { AuditUsageError, runAudit } from '../run'
import { evidenceDirOf, loadReports, SummarizeError } from '../summarize/load'
import { renderStatement } from '../summarize/render'
import type { ConsentAuditReport, Phase } from '../types'
import { parseArgs, usage, UsageError, type RunCommand, type SummarizeCommand } from './parse-args'

export interface Io {
  env: Record<string, string | undefined>
  cwd: string
  out: (line: string) => void
  err: (line: string) => void
}

const defaultIo: Io = {
  env: process.env,
  cwd: process.cwd(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
}

/**
 * The command line. Exit codes of `run`:
 * - 0: the run finished and its report is written.
 * - 1: the run ended early and its report is written; `failed` in it says where.
 * - 2: no report was written. The command could not start (bad arguments, an unreadable scenario,
 *   a missing code, a directory that is not empty), or the run failed before capturing anything.
 *
 * `summarize` exits 0 when the statement is written and 2 when an argument or a report was refused.
 */
export async function main(argv: readonly string[], io: Io = defaultIo): Promise<number> {
  let command
  try {
    command = parseArgs(argv)
  } catch (err) {
    if (!(err instanceof UsageError)) throw err
    io.err(`consent-audit: ${err.message}\n\n${usage}`)
    return 2
  }
  if (command.kind === 'help') {
    io.out(usage)
    return 0
  }
  try {
    return command.kind === 'summarize' ? await summarize(command, io) : await run(command, io)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    io.err(`consent-audit: ${message}`)
    return 2
  }
}

async function run(command: RunCommand, io: Io): Promise<number> {
  const at = (path: string) => resolve(io.cwd, path)
  const evidenceDir = at(command.evidence)
  const out = reportPathFor(evidenceDir, command.out && at(command.out))
  const inside = relative(evidenceDir, out)
  if (!inside.startsWith('..') && !isAbsolute(inside)) {
    throw new AuditUsageError(
      '--out must not be inside --evidence: the manifest lists the bundle as it was when the run ended',
    )
  }
  const loaded = await loadScenario(at(command.scenario), io.env)
  let scenario
  try {
    scenario = runnableFromEnv(loaded)
  } catch (err) {
    if (!(err instanceof ScenarioError)) throw err
    throw new ScenarioError(
      `${err.message}. consent-audit takes codes only from environment variables: give every container in the scenario an authCodeEnv`,
    )
  }
  const report = await runAudit({
    scenario,
    path: command.path,
    ...(command.driver ? { driver: command.driver, driverPath: at(command.driver) } : {}),
    evidenceDir,
    reportDir: dirname(out),
    headless: !command.headed,
    log: io.err,
  })
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, JSON.stringify(report, null, 2) + '\n')
  for (const line of summarise(report)) io.out(line)
  io.out(`report written to ${out}`)
  io.out(
    `evidence bundle written to ${evidenceDir} (${report.evidence.files.length} files and manifest.json)`,
  )
  return report.failed ? 1 : 0
}

/**
 * Renders the reports as one statement. Paths in it (the reports and their evidence folders) are
 * relative to the statement's folder, or to the working directory when it goes to standard output.
 */
async function summarize(command: SummarizeCommand, io: Io): Promise<number> {
  const out = command.out === undefined ? undefined : resolve(io.cwd, command.out)
  const loaded = await loadReports(command.reports, io.cwd)
  if (out && loaded.some((item) => item.path === out)) {
    throw new SummarizeError(`--out would overwrite the report ${command.out}`)
  }
  const base = out ? dirname(out) : io.cwd
  const shown = (path: string) => relative(base, path).split(sep).join('/') || '.'
  const statement = renderStatement(
    loaded.map((item) => ({
      report: item.report,
      source: shown(item.path),
      evidenceDir: shown(evidenceDirOf(item)),
    })),
  )
  if (!out) {
    io.out(statement.trimEnd())
    return 0
  }
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, statement)
  io.out(`statement written to ${out}`)
  return 0
}

/**
 * Where the report goes: `out` when given, otherwise `<name>.report.json` beside the evidence
 * directory. The directory is resolved first, so `--evidence .` names the folder, not `.`.
 */
export function reportPathFor(evidenceDir: string, out?: string): string {
  if (out) return out
  const dir = resolve(evidenceDir)
  return join(dirname(dir), `${basename(dir)}.report.json`)
}

export function summarise(report: ConsentAuditReport): string[] {
  const { consent } = report
  const count = (phase: Phase | null) => report.hits.filter((h) => h.phase === phase).length
  const hits = report.phases.map(({ phase }) => `${count(phase)} ${phase}`)
  if (count(null) > 0) hits.push(`${count(null)} after the run ended early`)
  return [
    `consent path ${consent.path}${'driver' in consent ? ` (driver ${consent.driver})` : ''}, container ${report.container} env-${report.environment}`,
    `phases: ${report.phases.map((p) => p.phase).join(', ') || 'none captured'}`,
    `hits: ${hits.join(', ') || 'none'}`,
    ...report.warnings.map((w) => `warning: ${w}`),
  ]
}
