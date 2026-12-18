import { SessionReportSchema, type SessionReport } from '@anthnyalxndr/gtm-preview/lib'
import { describe, expect, it } from 'vitest'
import { ConsentAuditReportSchema, type ConsentAuditReport } from './types'

const hit = {
  at: 1,
  vendor: 'ga4',
  host: 'www.google-analytics.com',
  path: '/g/collect',
  params: {},
  outcome: 'aborted' as const,
}

const session: SessionReport = SessionReportSchema.parse({
  version: 1,
  generatedAt: '2026-12-17T21:54:03.045Z',
  scenario: { name: 's', startUrl: 'https://example.com/' },
  container: { id: 'GTM-X', environment: 2, debugBuildLoaded: true },
  containers: [],
  hitPolicy: 'dry',
  tags: [],
  triggers: [],
  events: [],
  hits: [hit],
  unattributedHits: [],
  dataLayerPushes: [],
  errors: [],
  summary: {
    events: 0,
    tagsExecuted: 0,
    tagsBlocked: 0,
    tagsFailed: 0,
    hitsAttempted: 1,
    hitsSent: 0,
    mismatches: 0,
  },
})

const report = (): ConsentAuditReport => ({
  version: 1,
  site: { startUrl: 'https://example.com/', origin: 'https://example.com' },
  scenario: 's',
  container: 'GTM-X',
  environment: 2,
  startedAt: '2026-12-17T15:54:03.045-06:00',
  finishedAt: '2026-12-17T15:54:09.000-06:00',
  consent: { path: 'accept', driver: './accept.mjs', gpc: false },
  phases: [
    { phase: 'before-consent', until: 1 },
    { phase: 'after-consent', until: 2 },
    { phase: 'end' },
  ],
  hits: [{ ...hit, phase: 'before-consent' }],
  evidence: {
    dir: 'ev',
    manifest: { path: 'manifest.json', bytes: 2, sha256: 'cd' },
    files: [{ path: 'a.png', bytes: 1, sha256: 'ab' }],
    omitted: [],
    cookies: {
      'before-consent': {
        capturedAt: '2026-12-17T21:54:03.045Z',
        pageUrl: 'https://example.com/',
        registrableDomain: 'example.com',
        cookies: [],
      },
    },
  },
  warnings: [],
  session,
})

describe('ConsentAuditReportSchema', () => {
  it('accepts a report with every part the summary step reads', () => {
    expect(ConsentAuditReportSchema.parse(report())).toEqual(report())
  })

  it('needs timestamps with an offset', () => {
    expect(
      ConsentAuditReportSchema.safeParse({ ...report(), startedAt: '2026-12-17T15:54:03' }).success,
    ).toBe(false)
    expect(
      ConsentAuditReportSchema.safeParse({ ...report(), startedAt: '2026-12-17T21:54:03.045Z' })
        .success,
    ).toBe(true)
  })

  it('needs a phase on every hit, null only for one after a run ended early', () => {
    const unlabelled: Record<string, unknown> = { ...report().hits[0]! }
    delete unlabelled.phase
    expect(ConsentAuditReportSchema.safeParse({ ...report(), hits: [unlabelled] }).success).toBe(
      false,
    )
    expect(
      ConsentAuditReportSchema.safeParse({ ...report(), hits: [{ ...unlabelled, phase: null }] })
        .success,
    ).toBe(true)
  })

  it('refuses a phase the run cannot have', () => {
    expect(
      ConsentAuditReportSchema.safeParse({ ...report(), phases: [{ phase: 'during-consent' }] })
        .success,
    ).toBe(false)
  })

  it('carries the session report unchanged, failedHook included', () => {
    const ended = { ...report(), session: { ...session, failedHook: 'afterLoad' as const } }
    expect(ConsentAuditReportSchema.parse(ended).session!.failedHook).toBe('afterLoad')
  })

  it('takes a run that ended with no session, naming where it stopped', () => {
    const rest: Partial<ConsentAuditReport> = report()
    delete rest.session
    const ended = { ...rest, hits: [], failed: 'driver' as const }
    expect(ConsentAuditReportSchema.parse(ended)).toEqual(ended)
    expect(ConsentAuditReportSchema.safeParse({ ...ended, failed: 'elsewhere' }).success).toBe(
      false,
    )
    for (const failed of ['afterLoad', 'beforeClose', 'step', 'container', 'run']) {
      expect(ConsentAuditReportSchema.safeParse({ ...ended, failed }).success).toBe(true)
    }
  })

  it('needs the manifest hash in the evidence', () => {
    const evidence: Partial<ConsentAuditReport['evidence']> = report().evidence
    delete evidence.manifest
    expect(ConsentAuditReportSchema.safeParse({ ...report(), evidence }).success).toBe(false)
  })
})
