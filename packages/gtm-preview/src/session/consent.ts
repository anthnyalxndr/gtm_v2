import type { BrowserContextOptions } from 'playwright'
import type { SessionConsent } from '../report/types'
import type { ConsentPath, Scenario } from '../scenario/schema'

/** What the session records about a scenario's consent path, once that path has run. */
export function sessionConsent(consent: Scenario['consent']): SessionConsent {
  switch (consent.path) {
    case 'none':
      return { path: 'none', gpc: false }
    case 'gpc':
      return { path: 'gpc', gpc: true }
    case 'accept':
    case 'decline':
      // The scenario schema refuses these paths without a driver.
      return { path: consent.path, driver: consent.driver!, gpc: false }
  }
}

/**
 * The header half of Global Privacy Control. Set on the context, so it goes out with every
 * request from every page the session opens, including the first document request.
 */
export function contextOptionsFor(path: ConsentPath): BrowserContextOptions {
  return path === 'gpc' ? { extraHTTPHeaders: { 'Sec-GPC': '1' } } : {}
}

/**
 * The script half: what a page reads to honour the signal. Defined on the prototype with no
 * setter, as a browser that implements GPC does, so the page cannot switch it off.
 */
export function gpcInitScript(): string {
  return `Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
  get: () => true,
  enumerable: true,
  configurable: true,
})`
}
