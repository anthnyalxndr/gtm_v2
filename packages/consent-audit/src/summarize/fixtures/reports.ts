/**
 * Fixture run reports for the summarize tests, one per consent path plus the awkward cases. Each
 * is parsed with the run report schema, so a fixture cannot drift from what `run` writes. The
 * warnings come from the functions `run` uses, so their wording is the run's own.
 */
import {
  SessionReportSchema,
  type EventReport,
  type Hit,
  type SessionReport,
} from '@anthnyalxndr/gtm-preview/lib'
import { createHash } from 'node:crypto'
import { choiceWarnings, omittedWarnings } from '../../phases'
import {
  ConsentAuditReportSchema,
  type AuditHit,
  type ConsentAuditReport,
  type CookieEvidence,
  type CookieSnapshot,
  type Phase,
} from '../../types'

/** 2026-12-17T15:54:03.000-06:00 */
const T = Date.parse('2026-12-17T21:54:03.000Z')
const iso = (offsetMs: number) => {
  const local = new Date(T + offsetMs - 6 * 3600_000).toISOString().replace('Z', '')
  return `${local}-06:00`
}

const DENIED = {
  ad_storage: false,
  analytics_storage: false,
  ad_user_data: false,
  ad_personalization: false,
}
const GRANTED = {
  ad_storage: true,
  analytics_storage: true,
  ad_user_data: true,
  ad_personalization: true,
}

function hit(at: number, vendor: string, gcs?: string): Hit {
  const where: Record<string, [string, string]> = {
    ga4: ['region1.google-analytics.com', '/g/collect'],
    google_ads: ['www.google.com', '/ccm/collect'],
    meta: ['www.facebook.com', '/tr'],
  }
  const [host, path] = where[vendor]!
  return {
    at: T + at,
    vendor,
    host,
    path,
    params: gcs === undefined ? { tid: 'G-FIXTURE' } : { tid: 'G-FIXTURE', gcs },
    outcome: 'aborted',
  }
}

function event(
  at: number,
  eventId: number,
  eventName: string,
  consent: Record<string, boolean>,
  tags: EventReport['tags'],
  mismatches: EventReport['mismatches'] = [],
): EventReport {
  return {
    eventId,
    container: 'GTM-FIXTURE',
    groupId: 'load-1',
    pageUrl: 'https://shop.example.com/',
    eventName,
    at: T + at,
    triggers: [],
    tags,
    consent,
    hits: [],
    mismatches,
  }
}

const ga4Config = (decision: 'execute' | 'blocked') => ({
  name: 'GA4 - Configuration',
  type: 'googtag',
  decision,
  ...(decision === 'execute' ? { status: 'execute_succeeded' } : {}),
  params: {},
})
const metaPixel = (decision: 'execute' | 'blocked', status?: string) => ({
  name: 'Meta Pixel - PageView',
  type: 'html',
  decision,
  ...(status ? { status } : {}),
  params: {},
})

function session(
  events: EventReport[],
  hits: Hit[],
  extra: Partial<SessionReport> = {},
): SessionReport {
  const executed = events.flatMap((e) => e.tags).filter((t) => t.decision === 'execute')
  return SessionReportSchema.parse({
    version: 1,
    generatedAt: new Date(T + 12_000).toISOString(),
    scenario: { name: 'home page', startUrl: 'https://shop.example.com/' },
    container: { id: 'GTM-FIXTURE', environment: 2, debugBuildLoaded: true },
    containers: [{ id: 'GTM-FIXTURE' }],
    hitPolicy: 'dry',
    tags: [],
    triggers: [],
    events,
    hits,
    unattributedHits: [],
    dataLayerPushes: [],
    errors: [],
    summary: {
      events: events.length,
      tagsExecuted: executed.length,
      tagsBlocked: events.flatMap((e) => e.tags).filter((t) => t.decision === 'blocked').length,
      tagsFailed: executed.filter((t) => t.status === 'execute_failed').length,
      hitsAttempted: hits.length,
      hitsSent: 0,
      mismatches: events.flatMap((e) => e.mismatches).length,
    },
    ...extra,
  })
}

function cookie(name: string, party: 'first' | 'third' = 'first', domain?: string): CookieEvidence {
  return {
    name,
    domain: domain ?? (party === 'first' ? '.shop.example.com' : '.doubleclick.net'),
    path: '/',
    expires: name === 'CookieConsent' ? '2027-12-17T21:54:08.000Z' : null,
    secure: true,
    sameSite: 'Lax',
    party,
  }
}

function snapshot(at: number, cookies: CookieEvidence[]): CookieSnapshot {
  return {
    capturedAt: new Date(T + at).toISOString(),
    pageUrl: 'https://shop.example.com/',
    registrableDomain: 'example.com',
    cookies,
  }
}

/** Labels hits by phase the way `run` does, by the phase windows. */
function labelled(hits: Hit[], windows: ConsentAuditReport['phases']): AuditHit[] {
  return hits.map((h) => ({
    ...h,
    phase: windows.find((w) => w.until === undefined || h.at <= w.until)?.phase ?? null,
  }))
}

function files(label: string, phases: Phase[], video = true) {
  const hex = (seed: string) => createHash('sha256').update(seed).digest('hex')
  return [
    ...phases.flatMap((p) => [
      { path: `${p}.png`, bytes: 48_213, sha256: hex(`${label}-${p}-png`) },
      { path: `${p}.cookies.json`, bytes: 612, sha256: hex(`${label}-${p}-cookies`) },
    ]),
    ...(video
      ? [{ path: 'video/page-1.webm', bytes: 1_204_331, sha256: hex(`${label}-video`) }]
      : []),
  ]
}

function report(
  path: ConsentAuditReport['consent']['path'],
  parts: Omit<
    ConsentAuditReport,
    | 'version'
    | 'site'
    | 'scenario'
    | 'container'
    | 'environment'
    | 'consent'
    | 'startedAt'
    | 'finishedAt'
  > & {
    start: number
  },
): ConsentAuditReport {
  const { start, ...rest } = parts
  const consent =
    path === 'accept' || path === 'decline'
      ? { path, driver: `flows/consent/cookiebot-${path}.mjs`, gpc: false as const }
      : path === 'gpc'
        ? { path, gpc: true as const }
        : { path, gpc: false as const }
  return ConsentAuditReportSchema.parse({
    version: 1,
    site: { startUrl: 'https://shop.example.com/', origin: 'https://shop.example.com' },
    scenario: 'home page',
    container: 'GTM-FIXTURE',
    environment: 2,
    consent,
    ...rest,
    startedAt: iso(start),
    finishedAt: iso(start + 14_000),
  })
}

function manifest(label: string) {
  return {
    path: 'manifest.json',
    bytes: 1_318,
    sha256: createHash('sha256').update(`${label}-manifest`).digest('hex'),
  }
}

/** No choice made: only cookieless Google pings, a session cookie. Passes. */
export function noneReport(): ConsentAuditReport {
  const phases = [{ phase: 'before-consent' as const, until: T + 4_000 }, { phase: 'end' as const }]
  const hits = [hit(1_200, 'ga4', 'G100'), hit(8_000, 'ga4', 'G100')]
  return report('none', {
    start: 0,
    phases,
    hits: labelled(hits, phases),
    evidence: {
      dir: 'none',
      manifest: manifest('n0e'),
      files: files('none', ['before-consent', 'end']),
      omitted: [],
      cookies: {
        'before-consent': snapshot(4_000, [cookie('PHPSESSID')]),
        end: snapshot(10_000, [cookie('PHPSESSID')]),
      },
    },
    warnings: [],
    session: session(
      [
        event(500, 1, 'gtm.js', DENIED, [ga4Config('execute'), metaPixel('blocked')]),
        event(7_900, 2, 'page_view', DENIED, [ga4Config('execute')]),
      ],
      hits,
    ),
  })
}

const acceptPhases = [
  { phase: 'before-consent' as const, until: T + 5_000 },
  { phase: 'after-consent' as const, until: T + 7_000 },
  { phase: 'end' as const },
]
const acceptHits = [
  hit(1_200, 'ga4', 'G100'),
  hit(5_300, 'ga4', 'G111'),
  hit(5_400, 'google_ads', 'G111'),
  hit(5_500, 'meta'),
  hit(9_000, 'ga4', 'G111'),
]
const acceptCookies = [
  cookie('CookieConsent'),
  cookie('_ga'),
  cookie('_ga_FIXTURE'),
  cookie('_gcl_au'),
  cookie('_fbp'),
  cookie('IDE', 'third'),
]

/** Accepted on the banner: trackers start after the choice. Passes. */
export function acceptReport(warnings: string[] = []): ConsentAuditReport {
  return report('accept', {
    start: 20_000,
    phases: acceptPhases,
    hits: labelled(acceptHits, acceptPhases),
    evidence: {
      dir: 'accept',
      manifest: manifest('acc'),
      files: files('accept', ['before-consent', 'after-consent', 'end']),
      omitted: [],
      cookies: {
        'before-consent': snapshot(4_500, []),
        'after-consent': snapshot(7_000, acceptCookies),
        end: snapshot(10_000, acceptCookies),
      },
    },
    warnings,
    session: session(
      [
        event(500, 1, 'gtm.js', DENIED, [ga4Config('execute'), metaPixel('blocked')]),
        event(5_200, 2, 'cookie_consent_update', GRANTED, [
          metaPixel('execute', 'execute_succeeded'),
        ]),
        event(
          8_900,
          3,
          'page_view',
          GRANTED,
          [ga4Config('execute')],
          [{ kind: 'tag_without_hit', tag: 'Meta Pixel - PageView', tagType: 'html' }],
        ),
      ],
      acceptHits,
    ),
  })
}

/**
 * Accepted, but the tool saw two clicks during the choice and the video was left out: both
 * warnings in the run's own wording.
 */
export function warnedAcceptReport(): ConsentAuditReport {
  const omitted = [
    {
      path: 'video/page-1.webm',
      reason: 'its declared length is 3 seconds but it holds 41 seconds of frames',
    },
  ]
  const base = acceptReport([
    ...omittedWarnings(omitted),
    ...choiceWarnings({
      driverDone: true,
      afterConsent: true,
      choice: { at: T + 5_000, ordinary: 2, scripted: 0, unclicked: 0 },
    }),
  ])
  return ConsentAuditReportSchema.parse({
    ...base,
    evidence: {
      ...base.evidence,
      files: base.evidence.files.filter((f) => !f.path.startsWith('video/')),
      omitted,
    },
  })
}

const declinePhases = [
  { phase: 'before-consent' as const, until: T + 5_000 },
  { phase: 'after-consent' as const, until: T + 7_000 },
  { phase: 'end' as const },
]

/** Declined on the banner: only cookieless Google pings throughout. Passes. */
export function declineReport(): ConsentAuditReport {
  const hits = [
    hit(1_200, 'ga4', 'G100'),
    hit(5_300, 'ga4', 'G100'),
    hit(5_400, 'google_ads', 'G100'),
    hit(9_000, 'ga4', 'G100'),
  ]
  return report('decline', {
    start: 40_000,
    phases: declinePhases,
    hits: labelled(hits, declinePhases),
    evidence: {
      dir: 'decline',
      manifest: manifest('dec'),
      files: files('decline', ['before-consent', 'after-consent', 'end']),
      omitted: [],
      cookies: {
        'before-consent': snapshot(4_500, []),
        'after-consent': snapshot(7_000, [cookie('CookieConsent')]),
        end: snapshot(10_000, [cookie('CookieConsent')]),
      },
    },
    warnings: [],
    session: session(
      [
        event(500, 1, 'gtm.js', DENIED, [ga4Config('execute'), metaPixel('blocked')]),
        event(5_200, 2, 'cookie_consent_update', DENIED, [metaPixel('blocked')]),
      ],
      hits,
    ),
  })
}

/** Global Privacy Control sent, but a Meta pixel fires at the end and sets _fbp. Does not pass. */
export function gpcReport(): ConsentAuditReport {
  const phases = [{ phase: 'before-consent' as const, until: T + 4_000 }, { phase: 'end' as const }]
  const hits = [hit(1_200, 'ga4', 'G100'), hit(8_000, 'meta'), hit(8_100, 'ga4', 'G100')]
  return report('gpc', {
    start: 60_000,
    phases,
    hits: labelled(hits, phases),
    evidence: {
      dir: 'gpc',
      manifest: manifest('gpc'),
      files: files('gpc', ['before-consent', 'end']),
      omitted: [],
      cookies: {
        'before-consent': snapshot(4_000, []),
        end: snapshot(10_000, [cookie('_fbp')]),
      },
    },
    warnings: [],
    session: session(
      [
        event(500, 1, 'gtm.js', DENIED, [ga4Config('execute'), metaPixel('blocked')]),
        event(7_900, 2, 'scroll', DENIED, [metaPixel('execute', 'execute_succeeded')]),
      ],
      hits,
    ),
  })
}

/** No choice made, and the bundle holds only its manifest. */
export function noEvidenceReport(): ConsentAuditReport {
  const base = noneReport()
  return ConsentAuditReportSchema.parse({
    ...base,
    evidence: { ...base.evidence, files: [], omitted: [], cookies: {} },
  })
}

/**
 * Declined, but the consent driver failed in `afterLoad`: only before-consent was captured, and a
 * hit left after it.
 */
export function failedDeclineReport(): ConsentAuditReport {
  const phases = [{ phase: 'before-consent' as const, until: T + 4_000 }]
  const hits = [hit(1_200, 'ga4', 'G100'), hit(6_000, 'ga4', 'G100')]
  const error = 'waitForConsentUpdate: no consent update within 10000 ms of the click'
  return report('decline', {
    start: 40_000,
    phases,
    failed: 'afterLoad',
    hits: labelled(hits, phases),
    evidence: {
      dir: 'decline',
      manifest: manifest('fail'),
      files: [...files('decline', ['before-consent'])],
      omitted: [],
      cookies: { 'before-consent': snapshot(4_000, []) },
    },
    warnings: [
      `The run ended early: ${error}. The evidence covers only the phases captured before that.`,
    ],
    session: session(
      [
        event(500, 1, 'gtm.js', DENIED, [ga4Config('execute'), metaPixel('blocked')]),
        event(5_900, 2, 'scroll', DENIED, [ga4Config('execute')]),
      ],
      hits,
      { failedHook: 'afterLoad', errors: [error] },
    ),
  })
}

/**
 * Accepted, but no consent update arrived in time: only before-consent was captured, and a Meta
 * pixel and a Google Analytics hit left after the failure, while Tag Manager still saw consent
 * denied.
 */
export function failedAcceptReport(): ConsentAuditReport {
  const phases = [{ phase: 'before-consent' as const, until: T + 4_000 }]
  const hits = [hit(1_200, 'ga4', 'G100'), hit(6_000, 'meta'), hit(6_100, 'ga4', 'G100')]
  const error = 'waitForConsentUpdate: no consent update within 10000 ms of the click'
  return report('accept', {
    start: 20_000,
    phases,
    failed: 'afterLoad',
    hits: labelled(hits, phases),
    evidence: {
      dir: 'accept',
      manifest: manifest('fail-accept'),
      files: [...files('accept', ['before-consent'])],
      omitted: [],
      cookies: { 'before-consent': snapshot(4_000, []) },
    },
    warnings: [
      `The run ended early: ${error}. The evidence covers only the phases captured before that.`,
    ],
    session: session(
      [
        event(500, 1, 'gtm.js', DENIED, [ga4Config('execute'), metaPixel('blocked')]),
        event(5_900, 2, 'scroll', DENIED, [metaPixel('execute', 'execute_succeeded')]),
      ],
      hits,
      { failedHook: 'afterLoad', errors: [error] },
    ),
  })
}

/** A run whose container Google Tag Manager refused: no session and no hits. */
export function containerFailedReport(): ConsentAuditReport {
  const base = failedDeclineReport()
  const rest: Partial<ConsentAuditReport> = { ...base }
  delete rest.session
  return ConsentAuditReportSchema.parse({
    ...rest,
    failed: 'container',
    hits: [],
    warnings: [
      'The run ended early: the container GTM-FIXTURE answered 403. The evidence covers only the phases captured before that.',
    ],
  })
}

/** What gtm-preview writes on its own, passed to summarize by mistake. */
export function bareSessionReport(): SessionReport {
  return noneReport().session!
}
