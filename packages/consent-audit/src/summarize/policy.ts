/**
 * What a consent statement judges, kept in one place so it can grow. The renderer asks this
 * module what each hit and cookie means and never decides it itself.
 *
 * Seeded from the DeepScribe engagement's `TRACKERS` map (generate_test_results.py, 2026-08-17).
 * Its "google" trackers, GA4 and Google Ads, may send cookieless pings when consent is refused;
 * its "vendor" trackers, Bing UET among them, must send nothing. Its HubSpot, ZoomInfo,
 * Propensity and ShareThis entries are not here, because gtm-preview does not record hits to
 * them; their cookies are caught by the cookie rule below.
 */
import type { AuditHit, ConsentAuditReport, ConsentPath, CookieEvidence, Phase } from '../types'

export interface VendorPolicy {
  /** The name a reader knows the vendor by. */
  label: string
  /**
   * May send a cookieless ping when the visitor has not consented: a hit whose gcs parameter is
   * exactly `COOKIELESS_GCS`. Every other vendor must send nothing then.
   */
  cookieless: boolean
}

/** Keyed by gtm-preview's vendor id. A vendor missing here is a tracker that must send nothing. */
export const VENDORS: Readonly<Record<string, VendorPolicy>> = {
  ga4: { label: 'Google Analytics 4', cookieless: true },
  google_ads: { label: 'Google Ads', cookieless: true },
  // A Google tag that reads Consent Mode, but the DeepScribe policy did not cover it, so it is
  // held to the stricter rule until the owner decides otherwise.
  floodlight: { label: 'Google Floodlight', cookieless: false },
  microsoft_ads: { label: 'Microsoft Advertising (Bing UET)', cookieless: false },
  meta: { label: 'Meta Pixel', cookieless: false },
  linkedin: { label: 'LinkedIn Insight Tag', cookieless: false },
  tiktok: { label: 'TikTok Pixel', cookieless: false },
  pinterest: { label: 'Pinterest Tag', cookieless: false },
}

/**
 * Google's consent signal on a hit when ad storage and analytics storage are both denied. The
 * first digit after `G1` is ad storage, the second analytics storage; 1 is granted, 0 denied.
 */
export const COOKIELESS_GCS = 'G100'

export function vendorLabel(vendor: string): string {
  return VENDORS[vendor]?.label ?? vendor
}

/**
 * First-party cookie names that identify a visitor to a tracker. Any third-party cookie counts as
 * tracking too, whatever its name.
 */
const TRACKER_COOKIE_NAMES: readonly RegExp[] = [
  /^_ga(_.*)?$/, // Google Analytics
  /^_gac_/,
  /^_gid$/,
  /^_gat/,
  /^_dc_gtm_/,
  /^FPID$/, // Google tag first-party mode
  /^FPLC$/,
  /^_gcl_/, // Google Ads conversion linker
  /^__gads$/,
  /^__gpi$/,
  /^_fbp$/, // Meta
  /^_fbc$/,
  /^_uet(sid|vid|msclkid)$/, // Microsoft Advertising
  /^_cl(ck|sk)$/, // Microsoft Clarity
  /^hubspotutk$/, // HubSpot
  /^__hs(tc|sc|src)$/,
  /^li_fat_id$/, // LinkedIn
  /^_ttp$/, // TikTok
  /^_tt_enable_cookie$/,
  /^_pin_unauth$/, // Pinterest
]

/** A cookie that tracks the visitor: any third-party cookie, or a first-party one named above. */
export function isTrackingCookie(cookie: CookieEvidence): boolean {
  return cookie.party === 'third' || TRACKER_COOKIE_NAMES.some((name) => name.test(cookie.name))
}

/**
 * What a phase allows. `restricted`: only cookieless pings, and no tracking cookies. `open`:
 * anything. Before consent every path is restricted. After an accept the visitor agreed, so the
 * rest of the visit is open, but only when the run captured the phase after the choice: a run
 * that ended before it (no consent update arrived in time, say) does not show that the
 * acceptance took effect, so its later hits are judged as restricted. After a decline, with
 * Global Privacy Control, or with no choice made, the whole visit stays restricted. Hits after a
 * run ended early (phase null) follow the rule of the end of the visit.
 */
export type PhaseRule = 'restricted' | 'open'

export function ruleFor(
  path: ConsentPath,
  phase: Phase | null,
  afterChoiceCaptured: boolean,
): PhaseRule {
  if (path === 'accept' && afterChoiceCaptured && phase !== 'before-consent') return 'open'
  return 'restricted'
}

/** Whether the run captured the phase after the choice, which opens an accepted visit. */
export function afterChoiceCaptured(report: ConsentAuditReport): boolean {
  return report.phases.some((p) => p.phase === 'after-consent')
}

/** The rule for one phase of this report. */
export function ruleIn(report: ConsentAuditReport, phase: Phase | null): PhaseRule {
  return ruleFor(report.consent.path, phase, afterChoiceCaptured(report))
}

/** `allowed` under an open rule, `cookieless` for a ping the restricted rule allows. */
export type HitVerdict = 'allowed' | 'cookieless' | 'not allowed'

export function judgeHit(hit: AuditHit, rule: PhaseRule): HitVerdict {
  if (rule === 'open') return 'allowed'
  return VENDORS[hit.vendor]?.cookieless && hit.params.gcs === COOKIELESS_GCS
    ? 'cookieless'
    : 'not allowed'
}

export interface Verdict {
  /**
   * `incomplete` when nothing captured breaks the policy but the run ended early, or a restricted
   * phase it captured has no cookie snapshot, so its cookies were never checked.
   */
  result: 'pass' | 'fail' | 'incomplete'
  beforeConsent: {
    captured: boolean
    hits: number
    cookieless: number
    /** Null when no cookie snapshot was taken before consent. */
    trackingCookies: string[] | null
  }
  /** Each thing the policy does not allow, in plain words. */
  problems: string[]
  /** Each restricted phase the run captured but took no cookie snapshot in. */
  unchecked: Phase[]
}

/** Where a hit left, for a sentence. */
const HIT_WHERE: Record<Phase | 'null', string> = {
  'before-consent': 'before consent',
  'after-consent': 'after the choice',
  end: 'later in the visit',
  null: 'after the run ended early',
}

/** Where a cookie was seen, for a sentence. */
export const COOKIE_WHERE: Record<Phase, string> = {
  'before-consent': 'before consent',
  'after-consent': 'after the choice',
  end: 'at the end of the visit',
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The verdict on one run under this policy. */
export function judgeReport(report: ConsentAuditReport): Verdict {
  const problems: string[] = []
  const unchecked: Phase[] = []
  const phases: (Phase | null)[] = ['before-consent', 'after-consent', 'end', null]
  for (const phase of phases) {
    const rule = ruleIn(report, phase)
    const refused = new Map<string, number>()
    for (const hit of report.hits) {
      if (hit.phase !== phase || judgeHit(hit, rule) !== 'not allowed') continue
      refused.set(hit.vendor, (refused.get(hit.vendor) ?? 0) + 1)
    }
    for (const [vendor, n] of refused) {
      const kind = !VENDORS[vendor]?.cookieless
        ? ''
        : n === 1
          ? ' that was not a cookieless ping'
          : ' that were not cookieless pings'
      problems.push(
        `${plural(n, `${vendorLabel(vendor)} hit`)}${kind} ${HIT_WHERE[phase ?? 'null']}`,
      )
    }
    if (phase === null || rule === 'open') continue
    const cookies = trackingCookies(report, phase)
    if (cookies === null) {
      if (report.phases.some((p) => p.phase === phase)) {
        unchecked.push(phase)
      }
    } else if (cookies.length > 0) {
      problems.push(
        `${cookies.length === 1 ? 'tracking cookie' : 'tracking cookies'} ${cookies.join(', ')} ${COOKIE_WHERE[phase]}`,
      )
    }
  }
  const before = report.hits.filter((h) => h.phase === 'before-consent')
  return {
    result:
      problems.length > 0 ? 'fail' : report.failed || unchecked.length > 0 ? 'incomplete' : 'pass',
    beforeConsent: {
      captured: report.phases.some((p) => p.phase === 'before-consent'),
      hits: before.length,
      cookieless: before.filter((h) => judgeHit(h, 'restricted') === 'cookieless').length,
      trackingCookies: trackingCookies(report, 'before-consent'),
    },
    problems,
    unchecked,
  }
}

/** The tracking cookies of a phase's snapshot, or null when no snapshot was taken. */
function trackingCookies(report: ConsentAuditReport, phase: Phase): string[] | null {
  const snapshot = report.evidence.cookies[phase]
  return snapshot ? snapshot.cookies.filter(isTrackingCookie).map((c) => c.name) : null
}

/** The policy in plain sentences, for the statement's opening. Generated, so it cannot drift. */
export function describePolicy(): string[] {
  const cookieless = Object.values(VENDORS)
    .filter((v) => v.cookieless)
    .map((v) => v.label)
  return [
    `Before the visitor chooses, and for the whole visit after a decline, with Global Privacy Control, or when no choice is made, the site may send only cookieless pings and may set no tracking cookies. A cookieless ping is a hit from ${cookieless.join(' or ')} whose gcs parameter is ${COOKIELESS_GCS}. Every other tracker must send nothing.`,
    'After the visitor accepts, any hit and any cookie is allowed, but only when the run captured the phase after the choice. A run that ended before then does not show that the acceptance took effect, so the rest of its visit is judged as restricted.',
    'A restricted phase whose cookies were not captured in a snapshot cannot pass: its verdict is incomplete.',
    `A tracking cookie is any third-party cookie, or a first-party cookie that a known tracker sets, such as _ga from Google Analytics or _fbp from Meta.`,
  ]
}
