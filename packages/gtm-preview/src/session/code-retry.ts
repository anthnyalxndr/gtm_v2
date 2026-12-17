import { readdir } from 'node:fs/promises'
import { ContainerLoadError } from './run-session'

/**
 * Run a session, and once more with a fresh code when the container rejects one that came from
 * the cache: the environment was reauthorized since. An evidence directory that already holds a
 * bundle cannot take a second run, which happens when the container loads only after the first
 * capture. The stale code is dropped all the same, so running the command again works.
 */
export async function runWithCodeRetry<S extends { codeSource: string }, R>(opts: {
  scenario: S
  run: (scenario: S) => Promise<R>
  invalidate: () => Promise<void>
  refetch: () => Promise<S>
  evidenceDir?: string
  log: (line: string) => void
}): Promise<{ scenario: S; raw: R }> {
  try {
    return { scenario: opts.scenario, raw: await opts.run(opts.scenario) }
  } catch (err) {
    if (!(err instanceof ContainerLoadError) || opts.scenario.codeSource !== 'cache') throw err
    await opts.invalidate()
    if (opts.evidenceDir !== undefined && (await holdsFiles(opts.evidenceDir))) {
      throw new ContainerLoadError(
        `${err.message}. The cached code has been dropped. There was no automatic retry, because ${opts.evidenceDir} holds the evidence captured before the rejection; run again with --evidence naming a new directory`,
        { cause: err },
      )
    }
    opts.log('container rejected the cached code; refetching it and retrying once')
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
