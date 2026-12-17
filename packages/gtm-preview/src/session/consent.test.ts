import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { SessionConsentSchema } from '../report/types'
import { contextOptionsFor, gpcInitScript, sessionConsent } from './consent'

describe('sessionConsent', () => {
  it('states the path, the driver that clicked, and whether GPC was sent', () => {
    expect(sessionConsent({ path: 'none' })).toEqual({ path: 'none', gpc: false })
    expect(sessionConsent({ path: 'accept', driver: './accept.mjs' })).toEqual({
      path: 'accept',
      driver: './accept.mjs',
      gpc: false,
    })
    expect(sessionConsent({ path: 'decline', driver: './decline.mjs' })).toEqual({
      path: 'decline',
      driver: './decline.mjs',
      gpc: false,
    })
    expect(sessionConsent({ path: 'gpc' })).toEqual({ path: 'gpc', gpc: true })
  })

  it('cannot describe a click without its driver, or GPC under another path', () => {
    expect(SessionConsentSchema.safeParse({ path: 'accept', gpc: false }).success).toBe(false)
    expect(SessionConsentSchema.safeParse({ path: 'none', gpc: true }).success).toBe(false)
    expect(
      SessionConsentSchema.safeParse({ path: 'gpc', gpc: true, driver: './a.mjs' }).success,
    ).toBe(false)
  })
})

describe('contextOptionsFor', () => {
  it('sends Sec-GPC: 1 for path gpc and no extra header for any other path', () => {
    expect(contextOptionsFor('gpc')).toEqual({ extraHTTPHeaders: { 'Sec-GPC': '1' } })
    for (const path of ['none', 'accept', 'decline'] as const) {
      expect(contextOptionsFor(path)).toEqual({})
    }
  })
})

describe('gpcInitScript', () => {
  const evaluate = (code: string) =>
    runInNewContext(
      `class Navigator {}; const navigator = new Navigator(); ${gpcInitScript()}; ${code}`,
    ) as unknown

  it('makes navigator.globalPrivacyControl true', () => {
    expect(evaluate('navigator.globalPrivacyControl')).toBe(true)
  })

  it('cannot be turned off by the page assigning to it', () => {
    expect(evaluate('navigator.globalPrivacyControl = false; navigator.globalPrivacyControl')).toBe(
      true,
    )
  })
})
