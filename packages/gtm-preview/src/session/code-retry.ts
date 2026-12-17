import { readdir } from 'node:fs/promises'
import { ContainerLoadError } from './run-session'

interface WithContainers {
  containers: readonly { id: string; environment: number; codeSource: string }[]
}

/**
 * Run a session, and once more with fresh codes when a container rejects one that came from the
 * cache: its environment was reauthorized since. An evidence directory that already holds a
 * bundle cannot take a second run, which happens when the container loads only after the first
 * capture. The stale codes are dropped all the same, so running the command again works.
 */
export async function runWithCodeRetry<S extends WithContainers, R>(opts: {
  scenario: S
  run: (scenario: S) => Promise<R>
  invalidate: (id: string, environment: number) => Promise<void>
  refetch: () => Promise<S>
  evidenceDir?: string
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
    if (opts.evidenceDir !== undefined && (await holdsFiles(opts.evidenceDir))) {
      throw new ContainerLoadError(
        `${err.message}. The cached code for ${names} has been dropped. There was no automatic retry, because ${opts.evidenceDir} holds the evidence captured before the rejection; run again with --evidence naming a new directory`,
        err.rejected,
        { cause: err },
      )
    }
    opts.log(`the cached code for ${names} was rejected; refetching and retrying once`)
    const scenario = await opts.refetch()
    return { scenario, raw: await opts.run(scenario) }
  }
}

async function holdsFiles(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length > 0
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}
