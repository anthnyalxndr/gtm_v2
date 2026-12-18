/**
 * Reads run reports for the statement and refuses what it cannot vouch for: a file that is not a
 * consent-audit run report, a bare gtm-preview SessionReport, two runs of one consent path, or
 * runs of different sites, containers or environments.
 */
import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { SessionReportSchema } from '@anthnyalxndr/gtm-preview/lib'
import { ConsentAuditReportSchema, ConsentPathSchema, type ConsentAuditReport } from '../types'

export class SummarizeError extends Error {}

export interface LoadedReport {
  /** The file as the command line named it. */
  file: string
  /** The report's absolute path. */
  path: string
  report: ConsentAuditReport
}

/** Validates one report's text with the run report schema. */
export function parseReport(file: string, text: string): ConsentAuditReport {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (err) {
    throw new SummarizeError(`${file} is not JSON: ${(err as Error).message}`)
  }
  const parsed = ConsentAuditReportSchema.safeParse(json)
  if (parsed.success) return parsed.data
  if (SessionReportSchema.safeParse(json).success) {
    throw new SummarizeError(
      `${file} is a gtm-preview session report, not a consent-audit run report. It has no consent path, phases or evidence. Run the scenario through consent-audit run and summarize the report that writes.`,
    )
  }
  const issues = parsed.error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join('.') || '(top level)'}: ${i.message}`)
  throw new SummarizeError(
    `${file} is not a consent-audit run report (${issues.join('; ')}${parsed.error.issues.length > 3 ? '; …' : ''})`,
  )
}

/**
 * The reports in statement order: none, accept, decline, gpc. Refuses two runs of one path, and
 * runs that do not share a site origin, container and environment, since the header names one.
 */
export function orderReports(loaded: readonly LoadedReport[]): LoadedReport[] {
  const [first] = loaded
  if (!first) throw new SummarizeError('summarize needs at least one report')
  const byPath = new Map<string, LoadedReport>()
  for (const item of loaded) {
    const { path } = item.report.consent
    const other = byPath.get(path)
    if (other) {
      throw new SummarizeError(
        `${other.file} and ${item.file} are both runs of the ${path} consent path. A statement has one section per path, so give only one of them.`,
      )
    }
    byPath.set(path, item)
    for (const [what, value] of [
      ['site', (r: ConsentAuditReport) => r.site.origin],
      ['container', (r: ConsentAuditReport) => r.container],
      ['environment', (r: ConsentAuditReport) => String(r.environment)],
    ] as const) {
      if (value(item.report) !== value(first.report)) {
        throw new SummarizeError(
          `${first.file} and ${item.file} are runs of different ${what}s (${value(first.report)} and ${value(item.report)}). A statement covers one site, container and environment.`,
        )
      }
    }
  }
  return ConsentPathSchema.options.flatMap((path) => byPath.get(path) ?? [])
}

/** Reads, validates and orders the reports named on the command line. */
export async function loadReports(files: readonly string[], cwd: string): Promise<LoadedReport[]> {
  const loaded: LoadedReport[] = []
  for (const file of files) {
    const path = resolve(cwd, file)
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (err) {
      throw new SummarizeError(`cannot read ${file}: ${(err as Error).message}`)
    }
    loaded.push({ file, path, report: parseReport(file, text) })
  }
  return orderReports(loaded)
}

/** The bundle directory, resolved against the directory the report is in. */
export function evidenceDirOf(item: LoadedReport): string {
  return resolve(dirname(item.path), item.report.evidence.dir)
}

/**
 * The path as the disk names it: symbolic links followed, and on a case-insensitive disk the case
 * the disk stores, so `A.json` and `a.json` compare equal there. The part of the path that does
 * not exist yet is kept as given.
 */
export function canonicalPath(path: string): string {
  const missing: string[] = []
  let at = resolve(path)
  for (;;) {
    try {
      return join(realpathSync.native(at), ...missing)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err
      const parent = dirname(at)
      if (parent === at) return resolve(path)
      missing.unshift(basename(at))
      at = parent
    }
  }
}

/**
 * Refuses a statement path that is one of the reports or lies inside a report's evidence
 * directory, where it would overwrite a report or add a file the manifest does not list.
 */
export function checkStatementPath(out: string, loaded: readonly LoadedReport[]): void {
  const target = canonicalPath(out)
  for (const item of loaded) {
    if (target === canonicalPath(item.path)) {
      throw new SummarizeError(`--out would overwrite the report ${item.file}`)
    }
    const inside = relative(canonicalPath(evidenceDirOf(item)), target)
    if (!inside.startsWith('..') && !isAbsolute(inside)) {
      throw new SummarizeError(
        `--out is inside the evidence folder of ${item.file}. Write the statement outside the bundle, which its manifest describes as it was when the run ended.`,
      )
    }
  }
}
