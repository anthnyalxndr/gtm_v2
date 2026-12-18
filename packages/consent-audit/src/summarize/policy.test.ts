import { describe, expect, it } from 'vitest'
import type { AuditHit, CookieEvidence } from '../types'
import {
  acceptReport,
  declineReport,
  failedAcceptReport,
  failedDeclineReport,
  gpcReport,
  noEvidenceReport,
  noneReport,
} from './fixtures/reports'
import {
  COOKIELESS_GCS,
  describePolicy,
  isTrackingCookie,
  judgeHit,
  judgeReport,
  ruleFor,
  VENDORS,
} from './policy'

const hit = (vendor: string, gcs?: string): AuditHit => ({
  at: 1,
  vendor,
  host: 'h',
  path: '/p',
  params: gcs === undefined ? {} : { gcs },
  outcome: 'aborted',
  phase: 'before-consent',
})

const cookie = (name: string, party: 'first' | 'third' = 'first'): CookieEvidence => ({
  name,
  domain: '.example.com',
  path: '/',
  expires: null,
  secure: true,
  sameSite: 'Lax',
  party,
})

describe('ruleFor', () => {
  it('restricts before consent on every path', () => {
    for (const path of ['none', 'accept', 'decline', 'gpc'] as const) {
      expect(ruleFor(path, 'before-consent', true)).toBe('restricted')
    }
  })

  it('opens the rest of the visit only after an accept whose after-the-choice phase was captured', () => {
    expect(ruleFor('accept', 'after-consent', true)).toBe('open')
    expect(ruleFor('accept', 'end', true)).toBe('open')
    expect(ruleFor('accept', null, true)).toBe('open')
    for (const phase of ['after-consent', 'end', null] as const) {
      expect(ruleFor('accept', phase, false)).toBe('restricted')
    }
    for (const path of ['none', 'decline', 'gpc'] as const) {
      for (const phase of ['after-consent', 'end', null] as const) {
        expect(ruleFor(path, phase, true)).toBe('restricted')
      }
    }
  })
})

describe('judgeHit', () => {
  it('allows a cookieless ping from Google Analytics 4 and Google Ads only with gcs G100', () => {
    expect(COOKIELESS_GCS).toBe('G100')
    expect(judgeHit(hit('ga4', 'G100'), 'restricted')).toBe('cookieless')
    expect(judgeHit(hit('google_ads', 'G100'), 'restricted')).toBe('cookieless')
    expect(judgeHit(hit('ga4', 'G111'), 'restricted')).toBe('not allowed')
    expect(judgeHit(hit('ga4', 'G101'), 'restricted')).toBe('not allowed')
    expect(judgeHit(hit('ga4'), 'restricted')).toBe('not allowed')
  })

  it('allows nothing from a vendor that must send nothing, gcs or not', () => {
    for (const vendor of ['meta', 'microsoft_ads', 'floodlight', 'linkedin', 'an_unknown_vendor']) {
      expect(judgeHit(hit(vendor, 'G100'), 'restricted')).toBe('not allowed')
    }
  })

  it('allows any hit in an open phase', () => {
    expect(judgeHit(hit('meta'), 'open')).toBe('allowed')
  })
})

describe('isTrackingCookie', () => {
  it('counts every third-party cookie and known tracker names', () => {
    expect(isTrackingCookie(cookie('anything', 'third'))).toBe(true)
    for (const name of ['_ga', '_ga_ABC123', '_gid', '_gcl_au', '_fbp', '_uetvid', 'hubspotutk']) {
      expect(isTrackingCookie(cookie(name))).toBe(true)
    }
  })

  it('does not count a first-party cookie no tracker sets', () => {
    for (const name of ['CookieConsent', 'PHPSESSID', '_gallery', 'cart']) {
      expect(isTrackingCookie(cookie(name))).toBe(false)
    }
  })
})

describe('judgeReport', () => {
  it('passes the none, accept and decline fixtures', () => {
    for (const report of [noneReport(), acceptReport(), declineReport()]) {
      expect(judgeReport(report)).toMatchObject({ result: 'pass', problems: [] })
    }
  })

  it('counts the hits and tracking cookies before consent', () => {
    expect(judgeReport(acceptReport()).beforeConsent).toEqual({
      captured: true,
      hits: 1,
      cookieless: 1,
      trackingCookies: [],
    })
  })

  it('fails the gpc fixture for the Meta hit and the _fbp cookie, naming both', () => {
    expect(judgeReport(gpcReport())).toMatchObject({
      result: 'fail',
      problems: [
        '1 Meta Pixel hit later in the visit',
        'tracking cookie _fbp at the end of the visit',
      ],
    })
  })

  it('fails a tracker before consent even on the accept path', () => {
    const report = acceptReport()
    report.hits[0] = { ...report.hits[0]!, vendor: 'meta', params: {} }
    report.evidence.cookies['before-consent']!.cookies.push(cookie('_ga'))
    expect(judgeReport(report)).toMatchObject({
      result: 'fail',
      beforeConsent: { hits: 1, cookieless: 0, trackingCookies: ['_ga'] },
      problems: ['1 Meta Pixel hit before consent', 'tracking cookie _ga before consent'],
    })
  })

  it('says a Google hit that was not a cookieless ping is the problem', () => {
    const report = declineReport()
    report.hits[1] = { ...report.hits[1]!, params: { gcs: 'G111' } }
    expect(judgeReport(report).problems).toEqual([
      '1 Google Analytics 4 hit that was not a cookieless ping after the choice',
    ])
    report.hits[2] = { ...report.hits[2]!, vendor: 'ga4', params: {} }
    expect(judgeReport(report).problems).toEqual([
      '2 Google Analytics 4 hits that were not cookieless pings after the choice',
    ])
  })

  it('calls a run that ended early incomplete when nothing it captured breaks the policy', () => {
    expect(judgeReport(failedDeclineReport())).toMatchObject({ result: 'incomplete', problems: [] })
  })

  it('judges hits after a run ended early by the end-of-visit rule', () => {
    const report = failedDeclineReport()
    report.hits[1] = { ...report.hits[1]!, vendor: 'meta', params: {} }
    expect(judgeReport(report)).toMatchObject({
      result: 'fail',
      problems: ['1 Meta Pixel hit after the run ended early'],
    })
  })
})

describe('judgeReport without the evidence to judge by', () => {
  it('does not pass a decline run whose cookie snapshots are missing, and says which phases', () => {
    const report = declineReport()
    report.evidence.cookies = {}
    expect(judgeReport(report)).toMatchObject({
      result: 'incomplete',
      beforeConsent: { trackingCookies: null },
      problems: [],
      unchecked: ['before-consent', 'after-consent', 'end'],
    })
  })

  it('does not pass a report with no evidence bundle', () => {
    expect(judgeReport(noEvidenceReport())).toMatchObject({
      result: 'incomplete',
      unchecked: ['before-consent', 'end'],
    })
  })

  it('does not ask for a snapshot of a phase the run never captured, or of an open phase', () => {
    expect(judgeReport(gpcReport()).unchecked).toEqual([])
    const accept = acceptReport()
    delete accept.evidence.cookies.end
    expect(judgeReport(accept)).toMatchObject({ result: 'pass', unchecked: [] })
  })
})

describe('judgeReport on an accept run that ended before the choice took effect', () => {
  it('judges hits after the failure as restricted and names the Meta hit', () => {
    const report = failedAcceptReport()
    expect(judgeReport(report)).toMatchObject({
      result: 'fail',
      problems: ['1 Meta Pixel hit after the run ended early'],
    })
  })
})

describe('tracker cookie names', () => {
  it.each([
    '_gac_UA-1234-1',
    '_dc_gtm_UA-1234-1',
    'FPID',
    'FPLC',
    '_uetmsclkid',
    '_tt_enable_cookie',
  ])('fails a decline run that sets only %s before consent', (name) => {
    const report = declineReport()
    report.evidence.cookies['before-consent']!.cookies = [cookie(name)]
    expect(judgeReport(report)).toMatchObject({
      result: 'fail',
      problems: [`tracking cookie ${name} before consent`],
    })
  })
})

describe('describePolicy', () => {
  it('names the cookieless vendors from the vendor table', () => {
    const cookieless = Object.values(VENDORS).filter((v) => v.cookieless)
    expect(cookieless.map((v) => v.label)).toEqual(['Google Analytics 4', 'Google Ads'])
    expect(describePolicy()[0]).toContain('Google Analytics 4 or Google Ads')
    expect(describePolicy()[0]).toContain('G100')
  })
})
