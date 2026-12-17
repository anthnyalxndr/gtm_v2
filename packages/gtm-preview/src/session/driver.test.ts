import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { DriverError, driverContext, loadDriver, runDriver } from './driver'
import { RecordStream } from './record-stream'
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
    const page = {} as Page
    const ctx = driverContext(page, new RecordStream(), () => {})
    const err = await runDriver(driver, path, page, ctx).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DriverError)
    expect((err as Error).message).toMatch(/throws\.mjs: boom from the driver/)
  })
})

describe('driverContext', () => {
  it('gives a driver waitForRecord over the session records', async () => {
    const stream = new RecordStream()
    const ctx = driverContext({} as Page, stream, () => {})
    const record = { messageType: 'TAG_STATUS', capturedAt: Date.now() + 1 }
    const found = await ctx.waitForRecord(
      (r) => r.messageType === 'TAG_STATUS',
      () => stream.push(record),
    )
    expect(found).toBe(record)
    await expect(
      ctx.waitForRecord(
        () => true,
        () => {},
        20,
      ),
    ).rejects.toThrow(/within 20ms/)
  })
})
