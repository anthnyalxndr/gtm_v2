/**
 * The library entry, imported as `@anthnyalxndr/consent-audit`. The report schema is here for the
 * step that reads reports back; the command line is `index.ts`.
 */
export * from './types'
export { runAudit, AuditUsageError, type AuditOptions } from './run'
export type { ConsentDriver, ConsentDriverContext } from './driver'
export { redactCodes } from './redact'
