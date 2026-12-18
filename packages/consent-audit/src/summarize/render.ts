/**
 * Renders run reports as one markdown statement for counsel. Pure: reports in, text out. Every
 * judgement comes from `policy.ts`; every warning is placed by `warnings.ts`.
 */
import type { EventReport, SessionReport } from '@anthnyalxndr/gtm-preview/lib'
import { phaseAt } from '../phases'
import type {
  AuditHit,
  ConsentAuditReport,
  ConsentPath,
  CookieEvidence,
  FailedStage,
  Phase,
} from '../types'
import {
  describePolicy,
  isTrackingCookie,
  judgeHit,
  judgeReport,
  COOKIE_WHERE,
  ruleIn,
  vendorLabel,
  type Verdict,
} from './policy'
import { warningsFor } from './warnings'

export interface Section {
  report: ConsentAuditReport
  /** The report file, as the statement should name it. */
  source: string
  /** The evidence bundle directory, resolved against the report's directory, as the statement should name it. */
  evidenceDir: string
}

const PATH_TITLE: Record<ConsentPath, string> = {
  none: 'No choice made',
  accept: 'Consent accepted',
  decline: 'Consent declined',
  gpc: 'Global Privacy Control sent',
}

const PATH_SHORT: Record<ConsentPath, string> = {
  none: 'no choice',
  accept: 'accept',
  decline: 'decline',
  gpc: 'Global Privacy Control',
}

const PHASE_TITLE: Record<Phase, string> = {
  'before-consent': 'Before consent',
  'after-consent': 'After the choice',
  end: 'End of the visit',
}

const PHASES: readonly Phase[] = ['before-consent', 'after-consent', 'end']

const OUTCOME: Record<AuditHit['outcome'], string> = {
  aborted: 'stopped by the tool, not sent',
  sent: 'sent',
  sent_marked_debug: 'sent, marked as a test hit',
}

const STAGE: Record<FailedStage, string> = {
  contextOptions: 'while the browser was being set up',
  onContext: 'while the browser was being set up',
  afterLoad: 'while the page loaded or the consent choice was being made',
  beforeClose: 'while the final evidence was being captured',
  step: 'during one of the scenario steps after the consent choice',
  driver: "during the scenario's browsing script after the consent choice",
  container: 'because Google Tag Manager refused to load the container',
  run: 'elsewhere in the run',
}

const HIT_POLICY: Record<SessionReport['hitPolicy'], string> = {
  dry: 'stopped inside the browser, so none reached a vendor',
  debug: 'sent to the vendor, with Google Analytics hits marked as test hits',
  live: 'sent to the vendor unchanged',
}

const DECISION: Record<string, string> = {
  execute: 'ran',
  blocked: 'blocked',
  suppressed: 'held back',
  malware: 'stopped as malware',
  unknown: 'decision unknown',
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * Every character CommonMark or GitHub may end a line at: CR LF, a bare CR, LF, and the Unicode
 * line, paragraph and next-line separators.
 */
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029\u0085]/g

/** One line, whatever breaks the value held, so it can start no heading, row or list item. */
export function flatten(value: string): string {
  return value.replace(LINE_BREAK, ' ')
}

/**
 * A code span that no content can close early: its fence is one backtick longer than the longest
 * run of backticks in the value, and line breaks become spaces.
 */
export function code(value: string): string {
  const flat = flatten(value)
  const longest = Math.max(0, ...(flat.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  const pad = flat.startsWith('`') || flat.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${flat}${pad}${fence}`
}

/**
 * Text from a report, shown as itself. The site under audit sets much of it (page addresses, event
 * and cookie names, error messages), so markdown and HTML in it are escaped and line breaks become
 * spaces, and it cannot add a heading, a link, a verdict or a tag to the statement. Pipes are left
 * to `cell`, which escapes them inside tables.
 */
export function text(value: string): string {
  return (
    flatten(value)
      .replace(/&/g, '&amp;')
      .replace(/[\\`*_[\]<>~]/g, (c) => `\\${c}`)
      // Where the value starts a list item, a leading marker would open a heading, list or
      // break inside it, and leading spaces would let one in further along.
      .replace(/^\s+/, '')
      .replace(/^(?:[#+\-=]|\d+[.)])/, (m) => `${m.slice(0, -1)}\\${m.slice(-1)}`)
  )
}

/** Text made safe for one table cell. */
function cell(value: string): string {
  return flatten(value).replace(/\|/g, '\\|')
}

function table(head: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  ]
}

export function renderStatement(sections: readonly Section[]): string {
  const [first] = sections
  if (!first) throw new Error('a statement needs at least one report')
  const lines = [...header(sections), ...howToRead()]
  for (const section of sections) lines.push('', ...renderSection(section))
  return lines.join('\n') + '\n'
}

function header(sections: readonly Section[]): string[] {
  const { report } = sections[0]!
  const earliest = sections.reduce((a, b) =>
    Date.parse(b.report.startedAt) < Date.parse(a.report.startedAt) ? b : a,
  ).report.startedAt
  const latest = sections.reduce((a, b) =>
    Date.parse(b.report.finishedAt) > Date.parse(a.report.finishedAt) ? b : a,
  ).report.finishedAt
  return [
    `# Consent statement for ${text(report.site.origin)}`,
    '',
    `- Site: ${text(report.site.origin)}`,
    `- Period covered: ${earliest} to ${latest}`,
    `- Google Tag Manager container: ${report.container}, environment ${report.environment}`,
    `- Visits: ${sections.length}, one per consent path: ${sections.map((s) => PATH_SHORT[s.report.consent.path]).join(', ')}`,
  ]
}

function howToRead(): string[] {
  return [
    '',
    '## How to read this statement',
    '',
    'Each section below is one visit to the site by an automated browser that starts with no cookies. The visit is split into phases. Before consent runs from the moment the page opens until the visitor makes a choice on the consent banner, or, when no choice is made, until the first screenshot. After the choice runs from the choice until the page has settled and a second screenshot is taken. End of the visit covers the rest, up to the final screenshot.',
    '',
    'A hit is a request the page tried to send to an advertising or analytics vendor. The statement judges what the page attempted. With its default setting the tool stops every hit inside the browser so that nothing reaches the vendor, and the outcome column says when it did.',
    '',
    'The gcs value is the consent signal Google tags attach to their hits, copied from the hit as it was. In G100 the first digit after G1 is ad storage and the second is analytics storage, where 1 means granted and 0 means denied, so G100 means both were denied and G111 means both were granted.',
    '',
    'The consent state is what Google Tag Manager itself recorded at each of its events during the phase.',
    '',
    'The statement applies this policy:',
    '',
    ...describePolicy().map((line) => `- ${line}`),
    '',
    "A warning from the run is printed, in the run's own words, under the hit count of every phase it affects. A verdict that depends on a warning says it is qualified.",
  ]
}

function renderSection({ report, source, evidenceDir }: Section): string[] {
  const { consent } = report
  const verdict = judgeReport(report)
  const lines = [`## ${PATH_TITLE[consent.path]} (path ${consent.path})`, '']
  if (report.failed) {
    lines.push(
      `> This run ended early, ${STAGE[report.failed]} (stage ${code(report.failed)}). The statement below shows only what the run captured before that.`,
      '',
    )
  }
  lines.push(verdictLine(verdict, report.warnings.length), '')
  lines.push(
    `- Report: ${code(source)}`,
    `- Visit: ${report.startedAt} to ${report.finishedAt}`,
    `- Start page: ${text(report.site.startUrl)}`,
    `- Scenario: ${text(report.scenario)}`,
    ...('driver' in consent ? [`- Script that made the choice: ${code(consent.driver)}`] : []),
    `- Global Privacy Control signal: ${consent.gpc ? 'sent on every request' : 'not sent'}`,
    ...(report.session ? [`- Vendor hits: ${HIT_POLICY[report.session.hitPolicy]}`] : []),
  )
  for (const phase of PHASES) lines.push('', ...renderPhase(report, phase))
  if (report.hits.some((h) => h.phase === null) || eventsIn(report, null).length > 0) {
    lines.push('', ...renderPhase(report, null))
  }
  lines.push('', ...renderGtm(report), '', ...renderEvidence(report, evidenceDir))
  return lines
}

function verdictLine(verdict: Verdict, warnings: number): string {
  const word = { pass: 'Pass', fail: 'Does not pass', incomplete: 'Incomplete' }[verdict.result]
  const qualified = warnings > 0 ? `, qualified by ${plural(warnings, 'warning')} below` : ''
  const { beforeConsent: b } = verdict
  let before: string
  if (!b.captured) {
    before = 'The before-consent phase was not captured.'
  } else {
    const hits =
      b.hits === 0
        ? 'attempted no hits'
        : `attempted ${plural(b.hits, 'hit')}${b.cookieless > 0 ? `, of which ${b.cookieless} ${b.cookieless === 1 ? 'was a cookieless ping' : 'were cookieless pings'}` : ''}`
    // A comma closes the "of which" clause before the "and" that follows it.
    const and = b.cookieless > 0 ? ', and' : ' and'
    before =
      b.trackingCookies === null
        ? `Before consent the site ${hits}. No cookie snapshot was taken before consent, so its cookies were not checked.`
        : b.trackingCookies.length === 0
          ? `Before consent the site ${hits}${and} set no tracking cookies.`
          : `Before consent the site ${hits}${and} set ${plural(b.trackingCookies.length, 'tracking cookie')} (${text(b.trackingCookies.join(', '))}).`
  }
  const problems =
    verdict.problems.length > 0
      ? ` Not allowed by the policy: ${text(verdict.problems.join('; '))}.`
      : ''
  const later = verdict.unchecked.filter((p) => p !== 'before-consent')
  const unchecked =
    later.length > 0
      ? ` Not checked: no cookie snapshot was taken ${later.map((p) => COOKIE_WHERE[p]).join(' or ')}.`
      : ''
  return `**Verdict: ${word}${qualified}.** ${before}${problems}${unchecked}`
}

function renderPhase(report: ConsentAuditReport, phase: Phase | null): string[] {
  const title = phase ? PHASE_TITLE[phase] : 'After the run ended early'
  const lines = [`### ${title}`, '']
  const captured = phase === null || report.phases.some((p) => p.phase === phase)
  if (!captured) {
    const why =
      phase === 'after-consent' && (report.consent.path === 'none' || report.consent.path === 'gpc')
        ? 'This path makes no choice on the banner, so the visit has no phase after a choice.'
        : 'This phase was not captured, because the run ended before it.'
    lines.push(why)
    for (const w of warningsFor(report.warnings, phase)) lines.push('', `> Warning: ${text(w)}`)
    return lines
  }
  const hits = report.hits.filter((h) => h.phase === phase)
  const byVendor = new Map<string, number>()
  for (const h of hits) byVendor.set(h.vendor, (byVendor.get(h.vendor) ?? 0) + 1)
  const breakdown = [...byVendor].map(([v, n]) => `${n} ${text(vendorLabel(v))}`).join(', ')
  lines.push(
    hits.length === 0 ? 'Hits attempted: none.' : `Hits attempted: ${hits.length} (${breakdown}).`,
  )
  for (const w of warningsFor(report.warnings, phase)) lines.push('', `> Warning: ${text(w)}`)
  if (phase === null) {
    lines.push(
      '',
      'Everything in this part happened after the last phase the run captured, so no screenshot or cookie snapshot covers it.',
    )
  }
  if (hits.length > 0) {
    const rule = ruleIn(report, phase)
    const policy = {
      allowed: 'allowed',
      cookieless: 'cookieless ping, allowed',
      'not allowed': 'not allowed',
    }
    lines.push(
      '',
      ...table(
        ['Vendor', 'Host and path', 'Outcome', 'gcs', 'Policy'],
        hits.map((h) => [
          text(vendorLabel(h.vendor)),
          code(`${h.host}${h.path}`),
          OUTCOME[h.outcome],
          h.params.gcs === undefined ? 'not sent' : code(h.params.gcs),
          policy[judgeHit(h, rule)],
        ]),
      ),
    )
  }
  if (phase === null) return [...lines, '', ...renderConsentState(report, null)]
  lines.push('', ...renderCookies(report, phase), '', ...renderConsentState(report, phase))
  return lines
}

function renderCookies(report: ConsentAuditReport, phase: Phase): string[] {
  const snapshot = report.evidence.cookies[phase]
  if (!snapshot) return ['No cookie snapshot was taken in this phase.']
  const lines = [
    `Cookies present when the snapshot was taken at ${text(snapshot.capturedAt)}, on ${text(snapshot.pageUrl)}:`,
  ]
  for (const party of ['first', 'third'] as const) {
    const cookies = snapshot.cookies.filter((c) => c.party === party)
    const label = party === 'first' ? 'First-party cookies' : 'Third-party cookies'
    lines.push('')
    if (cookies.length === 0) {
      lines.push(`${label}: none.`)
      continue
    }
    lines.push(
      `${label} (${cookies.length}):`,
      '',
      ...table(
        ['Name', 'Domain', 'Expires', 'Tracking cookie'],
        cookies.map((c: CookieEvidence) => [
          code(c.name),
          text(c.domain),
          c.expires === null ? 'when the browser closes' : text(c.expires),
          isTrackingCookie(c) ? 'yes' : 'no',
        ]),
      ),
    )
  }
  return lines
}

function eventsIn(report: ConsentAuditReport, phase: Phase | null): EventReport[] {
  return (report.session?.events ?? []).filter((e) => phaseAt(report.phases, e.at) === phase)
}

function consentState(consent: Record<string, boolean>): string {
  const keys = Object.keys(consent).sort()
  if (keys.length === 0) return 'none reported'
  return keys.map((k) => `${text(k)} ${consent[k] ? 'granted' : 'denied'}`).join(', ')
}

function renderConsentState(report: ConsentAuditReport, phase: Phase | null): string[] {
  if (!report.session) {
    return [
      'Consent state Google Tag Manager saw: not available, because the run ended before the tool received its record of the session.',
    ]
  }
  const events = eventsIn(report, phase)
  if (events.length === 0) {
    return ['Consent state Google Tag Manager saw: it recorded no events in this phase.']
  }
  const states = new Map<string, { count: number; first: string }>()
  for (const e of events) {
    const state = consentState(e.consent)
    const seen = states.get(state)
    if (seen) seen.count++
    else states.set(state, { count: 1, first: e.eventName })
  }
  return [
    'Consent state Google Tag Manager saw:',
    '',
    ...table(
      ['Consent state', 'Google Tag Manager events'],
      [...states].map(([state, { count, first }]) => [state, `${count} (first: ${code(first)})`]),
    ),
  ]
}

function renderGtm(report: ConsentAuditReport): string[] {
  const lines = ['### What Google Tag Manager reported', '']
  const { session } = report
  if (!session) {
    lines.push(
      "Not available: the run ended before the tool received Google Tag Manager's record of the session.",
    )
    return lines
  }
  const s = session.summary
  lines.push(
    `Google Tag Manager recorded ${plural(s.events, 'event')} in container ${session.container.id}. Its tags ran ${plural(s.tagsExecuted, 'time')}, were blocked ${plural(s.tagsBlocked, 'time')} and failed ${plural(s.tagsFailed, 'time')}. The page attempted ${plural(s.hitsAttempted, 'hit')}, of which ${s.hitsSent} ${s.hitsSent === 1 ? 'was' : 'were'} sent to the vendor.`,
  )
  lines.push('', ...tagTable(report, session), '', ...mismatches(report, session))
  if (session.unattributedHits.length > 0) {
    lines.push(
      '',
      `${plural(session.unattributedHits.length, 'hit')} ${session.unattributedHits.length === 1 ? 'was' : 'were'} attempted before Google Tag Manager reported any event, so no tag can explain ${session.unattributedHits.length === 1 ? 'it' : 'them'}.`,
    )
  }
  if (session.errors.length > 0) {
    lines.push('', 'Notes the tool recorded during the session:', '')
    for (const e of session.errors) lines.push(`- ${text(e)}`)
  }
  return lines
}

function tagTable(report: ConsentAuditReport, session: SessionReport): string[] {
  const primary = session.events.filter((e) => e.container === session.container.id)
  const columns: (Phase | null)[] = [...PHASES]
  if (primary.some((e) => phaseAt(report.phases, e.at) === null)) columns.push(null)
  const tags = new Map<string, { type: string; counts: Map<Phase | null, Map<string, number>> }>()
  for (const event of primary) {
    const phase = phaseAt(report.phases, event.at)
    for (const tag of event.tags) {
      const entry = tags.get(tag.name) ?? { type: tag.type ?? '', counts: new Map() }
      tags.set(tag.name, entry)
      const counts = entry.counts.get(phase) ?? new Map<string, number>()
      entry.counts.set(phase, counts)
      const word = DECISION[tag.decision] ?? tag.decision
      counts.set(word, (counts.get(word) ?? 0) + 1)
      if (tag.status && /fail|exception/i.test(tag.status)) {
        counts.set('failed', (counts.get('failed') ?? 0) + 1)
      }
    }
  }
  if (tags.size === 0) return ['No tag of the container was nominated to run.']
  return [
    `What Google Tag Manager decided for each tag of ${session.container.id}, by phase:`,
    '',
    ...table(
      ['Tag', 'Type', ...columns.map((p) => (p ? PHASE_TITLE[p] : 'After the run ended early'))],
      [...tags].map(([name, { type, counts }]) => [
        text(name),
        type ? code(type) : 'unknown',
        ...columns.map((p) => {
          const c = counts.get(p)
          return c ? [...c].map(([word, n]) => `${word} ${n}`).join(', ') : 'none'
        }),
      ]),
    ),
  ]
}

function mismatches(report: ConsentAuditReport, session: SessionReport): string[] {
  const lines: string[] = []
  for (const event of session.events) {
    const phase = phaseAt(report.phases, event.at)
    const where = `${phase ? PHASE_TITLE[phase] : 'After the run ended early'}, at the Google Tag Manager event ${code(event.eventName)} on ${event.pageUrl === undefined ? 'an unknown page' : text(event.pageUrl)}`
    for (const m of event.mismatches) {
      lines.push(
        m.kind === 'tag_without_hit'
          ? `- ${where}: the tag ${code(m.tag)} ran, but the tool recorded no hit attempted for that event.`
          : `- ${where}: a ${text(vendorLabel(m.vendor))} hit to ${code(m.host)} was attempted, but no tag that ran could have sent it.`,
      )
    }
  }
  if (lines.length === 0) {
    return ["Mismatches between Google Tag Manager's decisions and the hits: none."]
  }
  return ["Mismatches between Google Tag Manager's decisions and the hits:", '', ...lines]
}

function renderEvidence(report: ConsentAuditReport, dir: string): string[] {
  const { evidence } = report
  const manifest = `${code(evidence.manifest.path)}, ${plural(evidence.manifest.bytes, 'byte')}, SHA-256 ${code(evidence.manifest.sha256)}`
  const lines = ['### Evidence', '']
  const noBundle =
    evidence.files.length === 0 &&
    evidence.omitted.length === 0 &&
    PHASES.every((p) => !evidence.cookies[p])
  if (noBundle) {
    lines.push(
      `No evidence bundle was captured for this run: there are no screenshots, cookie snapshots or recordings. The folder ${code(dir)} holds only its manifest, ${manifest}.`,
    )
    return lines
  }
  lines.push(
    `The evidence bundle is in the folder ${code(dir)}. Its manifest is ${manifest}. The manifest lists every file below with the same size and hash, so a file changed since the run would no longer match.`,
    '',
    ...table(
      ['File', 'Bytes', 'SHA-256'],
      evidence.files.map((f) => [code(f.path), String(f.bytes), code(f.sha256)]),
    ),
  )
  if (evidence.omitted.length > 0) {
    lines.push('', 'Recordings left out of the bundle:', '')
    for (const o of evidence.omitted) lines.push(`- ${code(o.path)}: ${text(o.reason)}`)
  }
  return lines
}
