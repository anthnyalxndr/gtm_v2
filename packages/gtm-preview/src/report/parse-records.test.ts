import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import raw from './fixtures/test-container-session.json'
import { buildReport, resolvedParams, type RawSession } from './parse-records'
import { SessionReportSchema, type SessionEvidence } from './types'
import { serialiseReport } from './write'

const meta = {
  scenario: { name: 'example-fixture', startUrl: 'http://127.0.0.1:4173/' },
  container: { id: 'GTM-WNX8FFXW', environment: 2 },
  hitPolicy: 'dry' as const,
  generatedAt: new Date('2026-09-19T12:00:00Z'),
}
const report = buildReport(raw as unknown as RawSession, meta)

describe('buildReport on a captured session', () => {
  it('reports the container and protocol', () => {
    expect(report.container).toEqual({
      id: 'GTM-WNX8FFXW',
      environment: 2,
      product: 'GTM',
      protocolVersion: '2',
      debugBuildLoaded: true,
    })
  })

  it('lists the container inventory from the first event', () => {
    expect(report.tags).toEqual([{ index: 0, name: 'GA4 - form_submit', type: 'gaawe' }])
    expect(report.triggers).toEqual([
      { name: 'Custom Event - form_submit', firingTags: [0], blockingTags: [] },
    ])
  })

  it('orders events by id and names them', () => {
    expect(report.events.map((e) => e.eventName)).toEqual([
      'gtm.init_consent',
      'gtm.init',
      'pre_snippet',
      'gtm.js',
      'gtm.dom',
      'gtm.load',
      'cta_click',
      'form_submit',
    ])
  })

  it('records the trigger verdict with its predicate on every event', () => {
    const cta = report.events.find((e) => e.eventName === 'cta_click')!
    expect(cta.triggers).toEqual([
      {
        name: 'Custom Event - form_submit',
        pass: false,
        predicates: [
          {
            function: 'eq',
            left: 'cta_click',
            right: 'form_submit',
            pass: false,
            ignored: undefined,
          },
        ],
        firingTags: [0],
        blockingTags: [],
      },
    ])
    expect(cta.tags).toEqual([])
  })

  it('records the tag decision, final status, and resolved params when a tag fires', () => {
    const fs = report.events.find((e) => e.eventName === 'form_submit')!
    expect(fs.triggers[0]?.pass).toBe(true)
    expect(fs.tags).toEqual([
      {
        name: 'GA4 - form_submit',
        type: 'gaawe',
        decision: 'execute',
        status: 'execute_succeeded',
        params: expect.objectContaining({
          eventName: 'form_submit',
          measurementIdOverride: 'G-PLACEHOLDER',
        }),
      },
    ])
    expect(fs.consent).toEqual({
      ad_storage: true,
      analytics_storage: true,
      ad_user_data: true,
      ad_personalization: true,
    })
  })

  it('attributes network hits to the event that caused them and keeps their outcome', () => {
    const fs = report.events.find((e) => e.eventName === 'form_submit')!
    expect(fs.hits.length).toBeGreaterThanOrEqual(1)
    expect(
      fs.hits.every(
        (h) => h.vendor === 'ga4' && h.eventName === 'form_submit' && h.outcome === 'aborted',
      ),
    ).toBe(true)
    expect(report.hits.filter((h) => h.eventName === 'fixture_ping')).toHaveLength(1)
  })

  it('keeps dataLayer pushes including the one before the snippet', () => {
    const names = report.dataLayerPushes.map((p) => (p.value as { event?: string }).event)
    expect(names[0]).toBe('pre_snippet')
    expect(names).toContain('form_submit')
  })

  it('summarises counts', () => {
    expect(report.summary).toEqual({
      events: 8,
      tagsExecuted: 1,
      tagsBlocked: 0,
      tagsFailed: 0,
      hitsAttempted: 5,
      hitsSent: 0,
      mismatches: 3,
    })
  })

  it("lists the fixture page's fake vendor hits, which fire before any GTM event, as unattributed", () => {
    expect(report.unattributedHits.map((h) => h.vendor)).toEqual([
      'ga4',
      'google_ads',
      'floodlight',
    ])
    expect(report.events.flatMap((e) => e.mismatches)).toEqual([])
    expect(report.events.find((e) => e.eventName === 'form_submit')!.mismatches).toEqual([])
  })

  it('marks the debug build as missing when no per-event records exist', () => {
    const empty = buildReport(
      { records: [], hits: [], dataLayer: [], errors: ['x'], debugBuildLoaded: false },
      meta,
    )
    expect(empty.container.debugBuildLoaded).toBe(false)
    expect(empty.events).toEqual([])
    expect(empty.errors).toEqual(['x'])
  })
})

describe('the consent path a session exercised (issue 84)', () => {
  const session = raw as unknown as RawSession

  it('reports path none for a session that declared nothing', () => {
    expect(report.consent).toEqual({ path: 'none', gpc: false })
  })

  it('reports the path, the driver and the GPC flag the session recorded', () => {
    const accept = { path: 'accept', driver: './flows/consent/a.mjs', gpc: false } as const
    expect(buildReport({ ...session, consent: accept }, meta).consent).toEqual(accept)
    const gpc = { path: 'gpc', gpc: true } as const
    expect(buildReport({ ...session, consent: gpc }, meta).consent).toEqual(gpc)
  })

  it('stays version 1, and a report written before the field still parses', () => {
    const written = JSON.parse(JSON.stringify(report)) as Record<string, unknown>
    expect(SessionReportSchema.parse(written).consent).toEqual({ path: 'none', gpc: false })
    delete written.consent
    expect(SessionReportSchema.parse(written).version).toBe(1)
  })
})

describe('the evidence a session captured (issue 86)', () => {
  const session = raw as unknown as RawSession
  const times = session.hits.map((h) => h.at)
  const evidence: SessionEvidence = {
    dir: 'evidence/accept',
    files: [{ path: 'a.png', bytes: 3, sha256: 'ab' }],
    omitted: [],
    cookies: {
      end: {
        capturedAt: '2026-12-16T20:00:00.000Z',
        pageUrl: 'http://127.0.0.1:4173/',
        registrableDomain: '127.0.0.1',
        cookies: [],
      },
    },
  }

  it('serialises a session without evidence byte for byte as before the fields existed', () => {
    // Written by the code as it stood before issue 86.
    const golden = readFileSync(
      new URL('./fixtures/test-container-report.json', import.meta.url),
      'utf8',
    )
    expect(serialiseReport(report)).toBe(golden)
  })

  it('gives every hit the phase whose window holds it, the boundary belonging to the earlier one', () => {
    const [first, ...rest] = [...new Set(times)].sort((a, b) => a - b)
    const second = rest[0]!
    expect(rest.length).toBeGreaterThan(1)
    const phased = buildReport(
      {
        ...session,
        phases: [
          { phase: 'before-consent', until: first! },
          { phase: 'after-consent', until: second },
          { phase: 'end' },
        ],
      },
      meta,
    )
    const expected = (at: number) =>
      at === first ? 'before-consent' : at === second ? 'after-consent' : 'end'
    expect(phased.hits.map((h) => h.phase)).toEqual(times.map(expected))
    // The copies filed under events and under "unattributed" say the same.
    const filed = [...phased.events.flatMap((e) => e.hits), ...phased.unattributedHits]
    expect(filed.length).toBeGreaterThan(0)
    for (const hit of filed) expect(hit.phase).toBe(expected(hit.at))
  })

  it('carries the evidence, stays version 1 and survives a write and a parse', () => {
    const built = buildReport(
      { ...session, evidence, phases: [{ phase: 'before-consent', until: 0 }, { phase: 'end' }] },
      meta,
    )
    const parsed = SessionReportSchema.parse(JSON.parse(serialiseReport(built)))
    expect(parsed.version).toBe(1)
    expect(parsed.evidence).toEqual(evidence)
    expect(parsed.hits.map((h) => h.phase)).toEqual(times.map(() => 'end'))
  })

  it('refuses a phase it does not know', () => {
    const written = JSON.parse(JSON.stringify(report)) as { hits: Record<string, unknown>[] }
    written.hits[0]!.phase = 'later'
    expect(SessionReportSchema.safeParse(written).success).toBe(false)
  })
})

describe('resolvedParams', () => {
  it('keeps the resolved half of each pair and strips the vtp_ prefix', () => {
    expect(
      resolvedParams({
        function: 'gaawe',
        vtp_eventName: ['tmpl', 'real'],
        tag_id: [6, 6],
        plain: 'x',
      }),
    ).toEqual({
      eventName: 'real',
      tag_id: 6,
      plain: 'x',
    })
  })
})
