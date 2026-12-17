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

type CodeSource = 'env' | 'cache' | 'api'
interface Scenario {
  code: string
  containers: { id: string; environment: number; codeSource: CodeSource }[]
}

/** A run that rejects the named containers once, and accepts the codes fetched after that. */
function setup(opts: { rejected?: string[]; primary?: CodeSource; secondary?: CodeSource } = {}) {
  const { rejected = ['GTM-1'], primary = 'cache', secondary = 'cache' } = opts
  const containers = [
    { id: 'GTM-1', environment: 2, codeSource: primary },
    { id: 'GTM-2', environment: 7, codeSource: secondary },
  ]
  const error = new ContainerLoadError('container returned HTTP 403', rejected)
  return {
    error,
    scenario: { code: 'stale', containers } as Scenario,
    run: vi.fn(async (s: Scenario) => {
      if (s.code === 'stale') throw error
      return `session with ${s.code}`
    }),
    invalidate: vi.fn<(id: string, environment: number) => Promise<void>>(async () => {}),
    refetch: vi.fn(async (): Promise<Scenario> => ({ code: 'fresh', containers })),
    log: () => {},
  }
}

describe('runWithCodeRetry', () => {
  it('retries once with a fresh code, into an evidence directory that is still empty', async () => {
    const opts = setup()
    const { scenario, raw } = await runWithCodeRetry({ ...opts, evidenceDir: dir })
    expect(raw).toBe('session with fresh')
    expect(scenario.code).toBe('fresh')
    expect(opts.invalidate.mock.calls).toEqual([['GTM-1', 2]])
  })

  it('retries when there is no evidence directory, or none was created yet', async () => {
    expect((await runWithCodeRetry(setup())).raw).toBe('session with fresh')
    const missing = join(dir, 'missing')
    const { raw } = await runWithCodeRetry({ ...setup(), evidenceDir: missing })
    expect(raw).toBe('session with fresh')
  })

  it('does not retry into a bundle, and names the cause and the code it dropped', async () => {
    await writeFile(join(dir, 'manifest.json'), '{}')
    const opts = setup({ rejected: ['GTM-2'] })
    const err = await runWithCodeRetry({ ...opts, evidenceDir: dir }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ContainerLoadError)
    expect((err as Error).message).toContain('HTTP 403')
    expect((err as Error).message).toMatch(/cached code for GTM-2 has been dropped/)
    expect((err as Error).message).toContain(dir)
    expect((err as Error).message).toMatch(/new directory/)
    expect(opts.run).toHaveBeenCalledTimes(1)
    expect(opts.refetch).not.toHaveBeenCalled()
    // The rejected container's code, not the primary's, so that running again fetches a new one.
    expect(opts.invalidate.mock.calls).toEqual([['GTM-2', 7]])
  })

  it('drops the code of every rejected container at once', async () => {
    const opts = setup({ rejected: ['GTM-1', 'GTM-2'] })
    await runWithCodeRetry(opts)
    expect(opts.invalidate.mock.calls).toEqual([
      ['GTM-1', 2],
      ['GTM-2', 7],
    ])
  })

  it('goes by where the rejected code came from, not the primary one', async () => {
    const stale = setup({ rejected: ['GTM-2'], primary: 'api' })
    expect((await runWithCodeRetry(stale)).raw).toBe('session with fresh')

    for (const secondary of ['api', 'env'] as const) {
      const good = setup({ rejected: ['GTM-2'], secondary })
      await expect(runWithCodeRetry(good)).rejects.toBe(good.error)
      expect(good.invalidate).not.toHaveBeenCalled()
    }
  })

  it('passes on any other error', async () => {
    const opts = setup()
    const boom = new Error('boom')
    opts.run.mockRejectedValue(boom)
    await expect(runWithCodeRetry(opts)).rejects.toBe(boom)
    expect(opts.invalidate).not.toHaveBeenCalled()
  })
})
