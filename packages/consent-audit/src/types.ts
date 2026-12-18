/**
 * Every shape consent-audit writes, as zod schemas, so a later step (the summary) can read a
 * report back and check it. TypeScript types are inferred from the schemas, never written twice.
 */
import { HitSchema, HookNameSchema, SessionReportSchema } from '@anthnyalxndr/gtm-preview/lib'
import { z } from 'zod'

/**
 * The consent state a run exercises. `accept` and `decline` click the site's own banner through a
 * driver module; `gpc` sends the Global Privacy Control signal and clicks nothing; `none` does
 * neither. Pushing a Consent Mode update ourselves is not offered, so a grant in a report always
 * came from the page.
 */
export const ConsentPathSchema = z.enum(['none', 'accept', 'decline', 'gpc'])
export type ConsentPath = z.infer<typeof ConsentPathSchema>

/**
 * The consent path a run exercised. `driver` is the module that clicked the banner, as the
 * command line spelled it. A union, so a report cannot claim a click without naming what
 * clicked, or Global Privacy Control under a path that did not send it.
 */
export const ConsentSchema = z.discriminatedUnion('path', [
  z.object({ path: z.literal('none'), gpc: z.literal(false) }).strict(),
  z.object({ path: z.literal('accept'), driver: z.string(), gpc: z.literal(false) }).strict(),
  z.object({ path: z.literal('decline'), driver: z.string(), gpc: z.literal(false) }).strict(),
  z.object({ path: z.literal('gpc'), gpc: z.literal(true) }).strict(),
])
export type Consent = z.infer<typeof ConsentSchema>

/**
 * The parts of a run that captured evidence, each ending where its screenshot and cookie
 * snapshot were taken, except that `before-consent` ends at the banner click when there is one.
 */
export const PhaseSchema = z.enum(['before-consent', 'after-consent', 'end'])
export type Phase = z.infer<typeof PhaseSchema>

/** A stretch of the run. A window starts where the one before it ends. */
export const PhaseWindowSchema = z
  .object({
    phase: PhaseSchema,
    /** Epoch milliseconds, inclusive, on the clock hits are timed by. Absent on `end`. */
    until: z.number().optional(),
  })
  .strict()
export type PhaseWindow = z.infer<typeof PhaseWindowSchema>

/** One cookie without its value. */
export const CookieEvidenceSchema = z.object({
  name: z.string(),
  domain: z.string(),
  path: z.string(),
  /** ISO timestamp, or null for a cookie that lasts until the browser closes. */
  expires: z.string().nullable(),
  secure: z.boolean(),
  sameSite: z.enum(['Strict', 'Lax', 'None']),
  /** First party when its domain is the page's registrable domain or under it. */
  party: z.enum(['first', 'third']),
})
export type CookieEvidence = z.infer<typeof CookieEvidenceSchema>

/** A cookie jar without values, as the evidence module writes it. */
export const CookieSnapshotSchema = z.object({
  capturedAt: z.string(),
  /** Without its query and fragment, which can carry cookie values (Google's `_gl` does). */
  pageUrl: z.string(),
  /** The domain that decides each cookie's party. */
  registrableDomain: z.string(),
  cookies: z.array(CookieEvidenceSchema),
})
export type CookieSnapshot = z.infer<typeof CookieSnapshotSchema>

export const EvidenceFileSchema = z.object({
  /** Relative to the bundle directory, with forward slashes. */
  path: z.string(),
  bytes: z.number(),
  sha256: z.string(),
})
export type EvidenceFile = z.infer<typeof EvidenceFileSchema>

/** A recording that should be in the bundle and is not. */
export const OmittedVideoSchema = z.object({
  /** Relative to the bundle directory, as in `EvidenceFile`. */
  path: z.string(),
  reason: z.string(),
})
export type OmittedVideo = z.infer<typeof OmittedVideoSchema>

/** `manifest.json` in the bundle directory. */
export const EvidenceManifestSchema = z.object({
  /** When the bundle was started, so no file in it is older. */
  createdAt: z.string(),
  label: z.string(),
  playwrightVersion: z.string(),
  /** `unknown` only when the run ended before it opened a browser context. */
  chromiumVersion: z.string(),
  /** Every file in the bundle except the manifest itself and any file `omitted` names. */
  files: z.array(EvidenceFileSchema),
  /** Empty when every recording is in the bundle. */
  omitted: z.array(OmittedVideoSchema),
})
export type EvidenceManifest = z.infer<typeof EvidenceManifestSchema>

/** The evidence bundle a run wrote, as its manifest describes it. */
export const EvidenceSchema = z.object({
  /**
   * The bundle directory relative to the report's own directory, with forward slashes. Resolve it
   * against the directory the report is in, so a report and bundle copied together still match.
   */
  dir: z.string(),
  /** `manifest.json` itself, hashed after it was written, so the report pins the bundle. */
  manifest: EvidenceFileSchema,
  files: z.array(EvidenceFileSchema),
  /** Recordings that should be in the bundle and are not. */
  omitted: z.array(OmittedVideoSchema),
  /** The cookie jar at each phase. `after-consent` is there only when a consent driver ran. */
  cookies: z.object({
    'before-consent': CookieSnapshotSchema.optional(),
    'after-consent': CookieSnapshotSchema.optional(),
    end: CookieSnapshotSchema.optional(),
  } satisfies Record<Phase, unknown>),
})
export type Evidence = z.infer<typeof EvidenceSchema>

/**
 * A vendor hit as gtm-preview reports it, with the phase it left in. `phase` is null only for a
 * hit that left after the last phase a run captured, which happens when the run ended early.
 */
export const AuditHitSchema = HitSchema.extend({ phase: PhaseSchema.nullable() })
export type AuditHit = z.infer<typeof AuditHitSchema>

/** ISO 8601 with an explicit offset, such as `2026-12-17T15:54:00.000-06:00`. */
const Timestamp = z.string().datetime({ offset: true })

/**
 * Where a run that ended early stopped: the gtm-preview hook that failed (`afterLoad` is a
 * failed consent driver), a scenario `step`, the flow `driver`, a rejected `container`, or
 * anything else in the `run`, including a click monitor that was not running before the consent
 * driver.
 */
export const FailedStageSchema = z.union([
  HookNameSchema,
  z.enum(['step', 'driver', 'container', 'run']),
])
export type FailedStage = z.infer<typeof FailedStageSchema>

/** What `consent-audit run` writes. */
export const ConsentAuditReportSchema = z.object({
  version: z.literal(1),
  /** The scenario's start URL and its origin. */
  site: z.object({ startUrl: z.string(), origin: z.string() }),
  /** The scenario's name. */
  scenario: z.string(),
  /** Public id of the scenario's primary GTM container. */
  container: z.string(),
  /** The container environment the run loaded, by number. */
  environment: z.number(),
  startedAt: Timestamp,
  finishedAt: Timestamp,
  consent: ConsentSchema,
  /** The phases the run captured, in order. */
  phases: z.array(PhaseWindowSchema),
  /**
   * Present when the run ended early, naming where. The first warning then says why. A report is
   * written for every run that captured anything, so a bundle can always be explained.
   */
  failed: FailedStageSchema.optional(),
  /** Every vendor hit the session saw, in order, each with its phase. Empty without `session`. */
  hits: z.array(AuditHitSchema),
  evidence: EvidenceSchema,
  /** Plain-language notes a reader of the evidence needs, such as an unclear consent click. */
  warnings: z.array(z.string()),
  /**
   * gtm-preview's own report of the session, as it built it, with every code redacted. Absent
   * when the session failed in a way that returned nothing: a step, the flow driver, a rejected
   * container, or the run itself (`failed` says which).
   */
  session: SessionReportSchema.optional(),
})
export type ConsentAuditReport = z.infer<typeof ConsentAuditReportSchema>
