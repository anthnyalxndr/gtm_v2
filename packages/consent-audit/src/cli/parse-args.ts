import { ConsentPathSchema, type ConsentPath } from '../types'

export interface RunCommand {
  kind: 'run'
  scenario: string
  path: ConsentPath
  driver?: string
  evidence: string
  out?: string
  headed: boolean
}

export interface SummarizeCommand {
  kind: 'summarize'
  /** One or more consent-audit run reports. */
  reports: string[]
  /** Where to write the statement; standard output when absent. */
  out?: string
}

export type Command = RunCommand | SummarizeCommand | { kind: 'help' }

export class UsageError extends Error {}

export const usage = `Usage: consent-audit run <scenario.json> --path none|accept|decline|gpc [--driver <path>] --evidence <dir> [--out <report.json>] [--headed]
       consent-audit summarize <report.json> [<report.json> ...] [--out <statement.md>]

run drives one gtm-preview session down a consent path and writes a report and an evidence bundle.

  --path <path>       none: no choice. accept or decline: click the banner with --driver.
                      gpc: send Global Privacy Control and click nothing.
  --driver <path>     Module whose default export clicks the banner (accept and decline only)
  --evidence <dir>    New or empty directory for screenshots, cookie jars, video and manifest
  --out <path>        Report path (default: <folder>.report.json beside the evidence folder)
  --headed            Show the browser

Authorization codes come only from the environment variables the scenario names in authCodeEnv.

Exit codes: 0 the run finished and the report is written; 1 the run ended early and the report,
written anyway, says where in "failed"; 2 no report was written.

summarize renders run reports, at most one per consent path, as one markdown statement. It
opens no browser.

  --out <path>        Statement path (default: standard output)

Exit codes: 0 the statement is written; 2 it was not, because an argument or a report was refused.`

const VALUE_FLAGS = new Set(['--path', '--driver', '--evidence', '--out'])

export function parseArgs(argv: readonly string[]): Command {
  const [command, ...rest] = argv
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    return { kind: 'help' }
  }
  if (command === 'summarize') return parseSummarize(rest)
  if (command !== 'run') throw new UsageError(`unknown command ${JSON.stringify(command)}`)
  const values = new Map<string, string>()
  const positional: string[] = []
  let headed = false
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '--headed') {
      headed = true
    } else if (VALUE_FLAGS.has(arg)) {
      const value = rest[++i]
      if (value === undefined || value.startsWith('--'))
        throw new UsageError(`${arg} needs a value`)
      if (values.has(arg)) throw new UsageError(`${arg} was given twice`)
      values.set(arg, value)
    } else if (arg.startsWith('--')) {
      throw new UsageError(`unknown option ${arg}`)
    } else {
      positional.push(arg)
    }
  }
  if (positional.length !== 1) throw new UsageError('run takes exactly one scenario file')
  const rawPath = values.get('--path')
  if (rawPath === undefined) throw new UsageError('--path is required')
  const path = ConsentPathSchema.safeParse(rawPath)
  if (!path.success) {
    throw new UsageError(`--path must be one of ${ConsentPathSchema.options.join(', ')}`)
  }
  const evidence = values.get('--evidence')
  if (evidence === undefined) throw new UsageError('--evidence is required')
  const driver = values.get('--driver')
  const clicksBanner = path.data === 'accept' || path.data === 'decline'
  if (clicksBanner && !driver) {
    throw new UsageError(`--path ${path.data} needs --driver, a module that clicks the banner`)
  }
  if (!clicksBanner && driver) {
    throw new UsageError(`--path ${path.data} clicks no banner, so it takes no --driver`)
  }
  return {
    kind: 'run',
    scenario: positional[0]!,
    path: path.data,
    ...(driver ? { driver } : {}),
    evidence,
    ...(values.has('--out') ? { out: values.get('--out')! } : {}),
    headed,
  }
}

function parseSummarize(rest: readonly string[]): SummarizeCommand {
  const reports: string[] = []
  let out: string | undefined
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '--out') {
      const value = rest[++i]
      if (value === undefined || value.startsWith('--')) throw new UsageError('--out needs a value')
      if (out !== undefined) throw new UsageError('--out was given twice')
      out = value
    } else if (arg.startsWith('--')) {
      throw new UsageError(`unknown option ${arg} for summarize`)
    } else {
      reports.push(arg)
    }
  }
  if (reports.length === 0) throw new UsageError('summarize needs at least one report file')
  return { kind: 'summarize', reports, ...(out !== undefined ? { out } : {}) }
}
