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
  /** A page whose in-page predicate runs here, once, against the records it holds by then. */
  const pageWith = (records: unknown[]) => {
    vi.stubGlobal('window', { [RECORDS_GLOBAL]: records })
    return {
      waitForFunction: async (fn: (arg: unknown) => boolean, arg: unknown) => {
        if (!fn(arg)) throw new Error('timeout')
      },
    } as unknown as Page
  }
  const consent = (command: string, capturedAt: number) => ({
    messageType: 'CONSENT_STATE',
    command,
    capturedAt,
  })
  const onLoad = consent('update', Date.now() - 1000)
  const soon = () => Date.now() + 5

  it('resolves for an update the click pushes before it returns', async () => {
    const records: unknown[] = [onLoad]
    const ctx = driverContext(pageWith(records), () => {})
    const click = async () => void records.push(consent('update', soon()))
    await expect(ctx.waitForConsentUpdate(click)).resolves.toBeUndefined()
  })

  it('does not take an update the page pushed while loading for the one the click causes', async () => {
    const ctx = driverContext(pageWith([onLoad]), () => {})
    await expect(ctx.waitForConsentUpdate(async () => {}, { timeoutMs: 5 })).rejects.toThrow(
      /GTM recorded no consent update within 5ms of the click/,
    )
  })

  it('does not take a consent default for an update', async () => {
    const records: unknown[] = []
    const ctx = driverContext(pageWith(records), () => {})
    const click = async () => void records.push(consent('default', soon()))
    await expect(ctx.waitForConsentUpdate(click, { timeoutMs: 5 })).rejects.toThrow(
      /no consent update/,
    )
  })

  it('lets the caller watch the whole wait, from before the click until the update', async () => {
    const order: string[] = []
    const records: unknown[] = []
    const ctx = driverContext(
      pageWith(records),
      () => {},
      async (wait) => {
        order.push('watch')
        await wait()
        order.push('updated')
      },
    )
    await ctx.waitForConsentUpdate(async () => {
      order.push('click')
      records.push(consent('update', soon()))
    })
    expect(order).toEqual(['watch', 'click', 'updated'])
  })

  it('reports a click that fails as itself', async () => {
    const ctx = driverContext(pageWith([]), () => {})
    const click = async () => {
      throw new Error('button not found')
    }
    await expect(ctx.waitForConsentUpdate(click)).rejects.toThrow('button not found')
  })
})
