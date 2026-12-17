import { ContainerLoadError } from './run-session'

interface WithContainers {
  containers: readonly { id: string; environment: number; codeSource: string }[]
}

/**
 * Run a session, and once more with fresh codes when a container rejects one that came from the
 * cache: its environment was reauthorized since.
 */
export async function runWithCodeRetry<S extends WithContainers, R>(opts: {
  scenario: S
  run: (scenario: S) => Promise<R>
  invalidate: (id: string, environment: number) => Promise<void>
  refetch: () => Promise<S>
  log: (line: string) => void
}): Promise<{ scenario: S; raw: R }> {
  try {
    return { scenario: opts.scenario, raw: await opts.run(opts.scenario) }
  } catch (err) {
    if (!(err instanceof ContainerLoadError)) throw err
    const stale = opts.scenario.containers.filter(
      (c) => c.codeSource === 'cache' && err.rejected.includes(c.id),
    )
    if (stale.length === 0) throw err
    for (const c of stale) await opts.invalidate(c.id, c.environment)
    const names = stale.map((c) => c.id).join(', ')
    opts.log(`the cached code for ${names} was rejected; refetching and retrying once`)
    const scenario = await opts.refetch()
    return { scenario, raw: await opts.run(scenario) }
  }
}
