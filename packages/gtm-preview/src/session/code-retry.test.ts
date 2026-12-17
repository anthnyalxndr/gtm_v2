import { describe, expect, it, vi } from 'vitest'
import { runWithCodeRetry } from './code-retry'
import { ContainerLoadError } from './run-session'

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
  it('retries once with a fresh code and returns the scenario that ran', async () => {
    const opts = setup()
    const { scenario, raw } = await runWithCodeRetry(opts)
    expect(raw).toBe('session with fresh')
    expect(scenario.code).toBe('fresh')
    expect(opts.invalidate.mock.calls).toEqual([['GTM-1', 2]])
  })

  it('does not retry a second time when the fresh code is rejected too', async () => {
    const opts = setup()
    opts.run.mockRejectedValue(opts.error)
    await expect(runWithCodeRetry(opts)).rejects.toBe(opts.error)
    expect(opts.run).toHaveBeenCalledTimes(2)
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
    expect(stale.invalidate.mock.calls).toEqual([['GTM-2', 7]])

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
