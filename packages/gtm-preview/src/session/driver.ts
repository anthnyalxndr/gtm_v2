import { access } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import type { Page } from 'playwright'
import { waitForConsentUpdate, waitForGtmEvent } from './steps'

/** What a driver receives besides the page. */
export interface DriverContext {
  /**
   * Resolve once GTM's debug feed reports an event with this name on the current page.
   * `count` waits for that many occurrences, for a second click that fires the same event.
   */
  waitForEvent: (event: string, opts?: { timeoutMs?: number; count?: number }) => Promise<void>
  /**
   * Make the banner click and resolve once GTM has recorded the Consent Mode update it causes.
   * A banner may store the choice before it updates consent, and the flow would otherwise start
   * under the old state. Wait for the button to be visible first: an update the page pushes
   * while loading is told apart by coming before this call.
   */
  waitForConsentUpdate: (
    click: () => Promise<unknown>,
    opts?: { timeoutMs?: number },
  ) => Promise<void>
  log: (line: string) => void
}

export type Driver = (page: Page, ctx: DriverContext) => Promise<void> | void

export class DriverError extends Error {
  constructor(
    public readonly driverPath: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(`driver ${driverPath}: ${message}`, options)
  }
}

/**
 * Import a driver module and return its default export. The module is arbitrary code that
 * runs with the CLI's permissions; scenarios are trusted input.
 */
export async function loadDriver(driverPath: string): Promise<Driver> {
  try {
    await access(driverPath)
  } catch {
    throw new DriverError(driverPath, 'file not found')
  }
  let mod: { default?: unknown }
  try {
    mod = (await import(pathToFileURL(driverPath).href)) as { default?: unknown }
  } catch (err) {
    throw new DriverError(
      driverPath,
      `failed to import: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    )
  }
  if (typeof mod.default !== 'function') {
    throw new DriverError(
      driverPath,
      'default export must be a function (page, ctx) => Promise<void>',
    )
  }
  return mod.default as Driver
}

/**
 * Runs a driver's `waitForConsentUpdate`, from before its click until GTM has recorded the
 * update. The click lands somewhere in between: Playwright first waits for the button to be
 * visible, still and uncovered.
 */
export type WatchChoice = (wait: () => Promise<void>) => Promise<void>

export function driverContext(
  page: Page,
  log: (line: string) => void,
  watchChoice: WatchChoice = (wait) => wait(),
): DriverContext {
  return {
    waitForEvent: (event, opts = {}) =>
      waitForGtmEvent(page, event, opts.timeoutMs ?? 10_000, opts.count ?? 1),
    waitForConsentUpdate: (click, opts = {}) =>
      watchChoice(() => waitForConsentUpdate(page, click, opts.timeoutMs ?? 10_000)),
    log,
  }
}

export async function runDriver(
  driver: Driver,
  driverPath: string,
  page: Page,
  log: (line: string) => void,
  watchChoice?: WatchChoice,
): Promise<void> {
  try {
    await driver(page, driverContext(page, log, watchChoice))
  } catch (err) {
    if (err instanceof DriverError) throw err
    throw new DriverError(driverPath, err instanceof Error ? err.message : String(err), {
      cause: err,
    })
  }
}
