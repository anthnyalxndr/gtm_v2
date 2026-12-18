import { access } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import type { DriverContext, RawRecord } from '@anthnyalxndr/gtm-preview/lib'
import type { Page } from 'playwright'

/** What a consent driver receives besides the page: gtm-preview's driver context and one more. */
export interface ConsentDriverContext extends DriverContext {
  /**
   * Make the banner click and resolve once GTM has recorded the Consent Mode update it causes.
   * A banner may store the choice before it updates consent, and the steps would otherwise start
   * under the old state. An update the page pushed while loading does not count, because only
   * records captured after the click began are considered. Wait for the button to be visible
   * first.
   */
  waitForConsentUpdate: (
    click: () => Promise<unknown>,
    opts?: { timeoutMs?: number },
  ) => Promise<void>
}

/** A consent driver module's default export. */
export type ConsentDriver = (page: Page, ctx: ConsentDriverContext) => Promise<void> | void

/**
 * Runs a driver's `waitForConsentUpdate`, from before its click until GTM has recorded the
 * update. The click lands somewhere in between: Playwright first waits for the button to be
 * visible, still and uncovered.
 */
export type WatchChoice = (wait: () => Promise<void>) => Promise<void>

export class ConsentDriverError extends Error {
  constructor(
    public readonly driverPath: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(`consent driver ${driverPath}: ${message}`, options)
  }
}

/** A Consent Mode update as GTM's debug build records it. A default never counts. */
export function isConsentUpdate(record: RawRecord): boolean {
  return record.messageType === 'CONSENT_STATE' && record.command === 'update'
}

/**
 * Import a consent driver module and return its default export. The module is arbitrary code
 * that runs with the command's permissions, so drivers are trusted input.
 */
export async function loadConsentDriver(driverPath: string): Promise<ConsentDriver> {
  try {
    await access(driverPath)
  } catch {
    throw new ConsentDriverError(driverPath, 'file not found')
  }
  let mod: { default?: unknown }
  try {
    mod = (await import(pathToFileURL(driverPath).href)) as { default?: unknown }
  } catch (err) {
    throw new ConsentDriverError(
      driverPath,
      `failed to import: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    )
  }
  if (typeof mod.default !== 'function') {
    throw new ConsentDriverError(
      driverPath,
      'default export must be a function (page, ctx) => Promise<void>',
    )
  }
  return mod.default as ConsentDriver
}

/**
 * gtm-preview's driver context with `waitForConsentUpdate` added, built on its `waitForRecord`:
 * the click is the action, and the first CONSENT_STATE update captured after the click began
 * ends the wait. `watchChoice` sees the whole wait, which is how the evidence finds the click.
 */
export function consentDriverContext(
  ctx: DriverContext,
  watchChoice: WatchChoice = (wait) => wait(),
): ConsentDriverContext {
  return {
    ...ctx,
    waitForConsentUpdate: (click, opts = {}) => {
      const timeoutMs = opts.timeoutMs ?? 10_000
      return watchChoice(async () => {
        try {
          await ctx.waitForRecord(isConsentUpdate, click, timeoutMs)
        } catch (err) {
          // waitForRecord's own timeout speaks of "the action"; a failed click stays as it is.
          if (err instanceof Error && /no matching record within/.test(err.message)) {
            throw new Error(`GTM recorded no consent update within ${timeoutMs}ms of the click`)
          }
          throw err
        }
      })
    },
  }
}

/** Run a consent driver, naming its file in any failure. */
export async function runConsentDriver(
  driver: ConsentDriver,
  driverPath: string,
  page: Page,
  ctx: ConsentDriverContext,
): Promise<void> {
  try {
    await driver(page, ctx)
  } catch (err) {
    if (err instanceof ConsentDriverError) throw err
    throw new ConsentDriverError(driverPath, err instanceof Error ? err.message : String(err), {
      cause: err,
    })
  }
}
