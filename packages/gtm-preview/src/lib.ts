/**
 * The library entry, imported as `@anthnyalxndr/gtm-preview/lib`. It runs a session and builds
 * its report from another package; the CLI is `index.ts`.
 */
export { ContainerLoadError, HookError, runSession, type RunOptions } from './session/run-session'
export type { Driver, DriverContext } from './session/driver'
export type { RawDataLayerPush, RawRecord } from './session/debug-queue'
export * from './scenario/schema'
export { buildReport, type RawSession, type ReportMeta } from './report/parse-records'
export * from './report/types'
