import type { BrowserContextOptions } from 'playwright'
import type { Consent, ConsentPath } from './types'

/** What the report records about a run's consent path. */
export function consentOf(path: ConsentPath, driver?: string): Consent {
  switch (path) {
    case 'none':
      return { path: 'none', gpc: false }
    case 'gpc':
      return { path: 'gpc', gpc: true }
    case 'accept':
    case 'decline':
      if (!driver) throw new Error(`path ${path} needs a driver that clicks the banner`)
      return { path, driver, gpc: false }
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

/** The init scripts a path needs, added before any page script runs. */
export function initScriptsFor(path: ConsentPath): string[] {
  return path === 'gpc' ? [gpcInitScript()] : []
}
