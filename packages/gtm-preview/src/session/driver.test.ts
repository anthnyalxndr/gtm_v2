import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileURLToPath } from 'node:url'
import { RECORDS_GLOBAL } from './debug-queue'
import { DriverError, driverContext, loadDriver, runDriver } from './driver'
import type { Page } from 'playwright'

const fixture = (name: string) =>
  fileURLToPath(new URL(`../../test/fixtures/drivers/${name}`, import.meta.url))

describe('loadDriver', () => {
  it('imports a module with a default function export', async () => {
    const driver = await loadDriver(fixture('codegen-like.mjs'))
    expect(typeof driver).toBe('function')
  })
  it('names the file when it does not exist', async () => {
    await expect(loadDriver(fixture('missing.mjs'))).rejects.toThrow(/missing\.mjs: file not found/)
  })
  it('rejects a module without a default function', async () => {
    await expect(loadDriver(fixture('no-default.mjs'))).rejects.toThrow(
      /default export must be a function/,
    )
  })
})

describe('runDriver', () => {
  it('wraps a throwing driver in a DriverError that names the file', async () => {
    const path = fixture('throws.mjs')
    const driver = await loadDriver(path)
    const err = await runDriver(driver, path, {} as Page, () => {}).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DriverError)
    expect((err as Error).message).toMatch(/throws\.mjs: boom from the driver/)
  })
})

describe('ctx.waitForConsentUpdate', () => {
  afterEach(() => vi.unstubAllGlobals())
  /** A page whose in-page predicate runs here, once, against the given records. */
  const pageWith = (records: unknown[]) => {
    vi.stubGlobal('window', { [RECORDS_GLOBAL]: records })
    return {
      waitForFunction: async (fn: (arg: unknown) => boolean, arg: unknown) => {
        if (!fn(arg)) throw new Error('timeout')
      },
    } as unknown as Page
  }
  const update = { messageType: 'CONSENT_STATE', command: 'update' }
  const byDefault = { messageType: 'CONSENT_STATE', command: 'default' }

  it('resolves once GTM has recorded a consent update', async () => {
    const ctx = driverContext(pageWith([byDefault, update]), () => {})
    await expect(ctx.waitForConsentUpdate()).resolves.toBeUndefined()
  })

  it('does not take the consent default for an update', async () => {
    const ctx = driverContext(pageWith([byDefault]), () => {})
    await expect(ctx.waitForConsentUpdate({ timeoutMs: 5 })).rejects.toThrow(
      /GTM did not record a consent update within 5ms/,
    )
  })

  it('can wait for a later update on a page that already had one', async () => {
    await expect(
      driverContext(pageWith([update]), () => {}).waitForConsentUpdate({ timeoutMs: 5, count: 2 }),
    ).rejects.toThrow(/GTM did not record 2 consent updates within 5ms/)
    await expect(
      driverContext(pageWith([update, update]), () => {}).waitForConsentUpdate({ count: 2 }),
    ).resolves.toBeUndefined()
  })
})
