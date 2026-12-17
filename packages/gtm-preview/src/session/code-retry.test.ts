import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithCodeRetry } from './code-retry'
import { ContainerLoadError } from './run-session'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gtm-preview-retry-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

/** A run that rejects the cached code and accepts the one fetched after it. */
function setup(codeSource: 'cache' | 'api' = 'cache') {
  const rejected = new ContainerLoadError('container GTM-1 env-2 returned HTTP 403')
  return {
    rejected,
    scenario: { codeSource, code: 'stale' },
    run: vi.fn(async (s: { code: string }) => {
      if (s.code === 'stale') throw rejected
      return `session with ${s.code}`
    }),
    invalidate: vi.fn(async () => {}),
    refetch: vi.fn(async () => ({ codeSource: 'api' as const, code: 'fresh' })),
    log: () => {},
  }
}

describe('runWithCodeRetry', () => {
  it('retries once with a fresh code, into an evidence directory that is still empty', async () => {
    const opts = setup()
    const { scenario, raw } = await runWithCodeRetry({ ...opts, evidenceDir: dir })
    expect(raw).toBe('session with fresh')
    expect(scenario.code).toBe('fresh')
    expect(opts.invalidate).toHaveBeenCalledTimes(1)
  })

  it('retries when there is no evidence directory, or none was created yet', async () => {
    expect((await runWithCodeRetry(setup())).raw).toBe('session with fresh')
    const missing = join(dir, 'missing')
    const { raw } = await runWithCodeRetry({ ...setup(), evidenceDir: missing })
    expect(raw).toBe('session with fresh')
  })

  it('does not retry into a bundle, names the real cause, and drops the stale code', async () => {
    await writeFile(join(dir, 'manifest.json'), '{}')
    const opts = setup()
    const err = await runWithCodeRetry({ ...opts, evidenceDir: dir }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ContainerLoadError)
    expect((err as Error).message).toContain('HTTP 403')
    expect((err as Error).message).toContain(dir)
    expect((err as Error).message).toMatch(/new directory/)
    expect(opts.run).toHaveBeenCalledTimes(1)
    // So that running the command again fetches a fresh one.
    expect(opts.invalidate).toHaveBeenCalledTimes(1)
    expect(opts.refetch).not.toHaveBeenCalled()
  })

  it('passes on a rejection of a code that did not come from the cache, and any other error', async () => {
    const api = setup('api')
    await expect(runWithCodeRetry(api)).rejects.toBe(api.rejected)
    const other = setup()
    const boom = new Error('boom')
    other.run.mockRejectedValue(boom)
    await expect(runWithCodeRetry(other)).rejects.toBe(boom)
    expect(other.invalidate).not.toHaveBeenCalled()
  })
})
