import { describe, expect, it, vi } from 'vitest'
import type { ResolvedCode } from '../auth/environment-codes'
import { parseScenario, resolveScenario } from '../scenario/schema'
import { runWithCodeRetry } from '../session/code-retry'
import { ContainerLoadError } from '../session/run-session'
import { prepare, type CodeResolver } from './prepare'

/** A resolver that answers from the cache until asked to refresh, then from the API. */
function resolver() {
  const code = (id: string, source: ResolvedCode['source']): ResolvedCode => ({
    authCode: `${source}-code-${id}`,
    environmentId: id === 'GTM-PRIMARY' ? 2 : 7,
    environmentName: 'Latest',
    source,
  })
  return {
    resolve: vi.fn<CodeResolver['resolve']>(async (id, _env, opts) =>
      code(id, opts?.refresh ? 'api' : 'cache'),
    ),
    previewWorkspace: vi.fn<CodeResolver['previewWorkspace']>(async (id) => ({
      ...code(id, 'api'),
      environmentId: 9,
    })),
    invalidate: vi.fn(async () => {}),
  }
}

const loaded = (env: Record<string, string> = {}, secondCodeEnv?: string) =>
  resolveScenario(
    parseScenario({
      name: 'two',
      startUrl: 'https://example.test/',
      container: { id: 'GTM-PRIMARY', environment: 'Latest' },
      alsoInstrument: [
        { id: 'GTM-SECOND', environment: 7, ...(secondCodeEnv && { authCodeEnv: secondCodeEnv }) },
      ],
    }),
    env,
  )
const sources = (s: { containers: { id: string; codeSource: string }[] }) =>
  s.containers.map((c) => [c.id, c.codeSource])
const quiet = () => {}

describe('prepare', () => {
  it('gives each container the source of its own code', async () => {
    const r = resolver()
    expect(sources(await prepare(loaded(), r, false, undefined, quiet))).toEqual([
      ['GTM-PRIMARY', 'cache'],
      ['GTM-SECOND', 'cache'],
    ])
    expect(sources(await prepare(loaded(), r, true, undefined, quiet))).toEqual([
      ['GTM-PRIMARY', 'api'],
      ['GTM-SECOND', 'api'],
    ])
    const mixed = await prepare(loaded({ SECOND: 's' }, 'SECOND'), r, false, undefined, quiet)
    expect(sources(mixed)).toEqual([
      ['GTM-PRIMARY', 'cache'],
      ['GTM-SECOND', 'env'],
    ])
  })

  it('marks a previewed workspace as fetched from the API', async () => {
    const s = await prepare(loaded(), resolver(), false, 'Draft', quiet)
    expect(sources(s)).toEqual([
      ['GTM-PRIMARY', 'api'],
      ['GTM-SECOND', 'cache'],
    ])
    expect(s.container.environment).toBe(9)
  })

  it('lets the CLI retry a rejected cached code of a container the scenario also instruments', async () => {
    const r = resolver()
    const run = vi.fn(async (s: { containers: { id: string; authCode: string }[] }) => {
      const second = s.containers.find((c) => c.id === 'GTM-SECOND')!
      if (second.authCode.startsWith('cache')) {
        throw new ContainerLoadError('GTM-SECOND returned HTTP 403', ['GTM-SECOND'])
      }
      return 'session'
    })
    const { raw } = await runWithCodeRetry({
      scenario: await prepare(loaded(), r, false, undefined, quiet),
      run,
      invalidate: r.invalidate,
      refetch: () => prepare(loaded(), r, true, undefined, quiet),
      log: quiet,
    })
    expect(raw).toBe('session')
    expect(r.invalidate.mock.calls).toEqual([['GTM-SECOND', 7]])
  })
})
