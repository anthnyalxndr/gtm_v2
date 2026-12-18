import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { ConsentSchema } from './types'
import { consentOf, contextOptionsFor, gpcInitScript, initScriptsFor } from './consent'

describe('consentOf', () => {
  it('states the path, the driver that clicked, and whether GPC was sent', () => {
    expect(consentOf('none')).toEqual({ path: 'none', gpc: false })
    expect(consentOf('accept', './accept.mjs')).toEqual({
      path: 'accept',
      driver: './accept.mjs',
      gpc: false,
    })
    expect(consentOf('decline', './decline.mjs')).toEqual({
      path: 'decline',
      driver: './decline.mjs',
      gpc: false,
    })
    expect(consentOf('gpc')).toEqual({ path: 'gpc', gpc: true })
  })

  it('refuses a banner path without its driver', () => {
    expect(() => consentOf('accept')).toThrow(/needs a driver/)
  })

  it('cannot describe a click without its driver, or GPC under another path', () => {
    expect(ConsentSchema.safeParse({ path: 'accept', gpc: false }).success).toBe(false)
    expect(ConsentSchema.safeParse({ path: 'none', gpc: true }).success).toBe(false)
    expect(ConsentSchema.safeParse({ path: 'gpc', gpc: true, driver: './a.mjs' }).success).toBe(
      false,
    )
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

  it('defines it on the prototype, not on the instance', () => {
    expect(evaluate(`Object.getOwnPropertyNames(navigator)`)).toEqual([])
    expect(evaluate(`'globalPrivacyControl' in Navigator.prototype`)).toBe(true)
  })

  it('cannot be turned off by the page assigning to it', () => {
    expect(evaluate('navigator.globalPrivacyControl = false; navigator.globalPrivacyControl')).toBe(
      true,
    )
  })

  it('is added only on path gpc', () => {
    expect(initScriptsFor('gpc')).toEqual([gpcInitScript()])
    for (const path of ['none', 'accept', 'decline'] as const)
      expect(initScriptsFor(path)).toEqual([])
  })
})
