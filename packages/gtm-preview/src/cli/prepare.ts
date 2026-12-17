import type { EnvironmentCodeResolver } from '../auth/environment-codes'
import {
  runnableFromEnv,
  type InstrumentedContainer,
  type LoadedScenario,
  type RunnableScenario,
} from '../scenario/schema'

/** The parts of the resolver that turn a container and environment into a code. */
export type CodeResolver = Pick<EnvironmentCodeResolver, 'resolve' | 'previewWorkspace'>

/** A code for each further container the scenario names, from the environment or the API. */
async function resolveExtras(
  loaded: LoadedScenario,
  resolver: CodeResolver,
  refresh: boolean,
  log: (line: string) => void,
): Promise<InstrumentedContainer[]> {
  const out: InstrumentedContainer[] = []
  for (const spec of loaded.alsoInstrument) {
    const fromEnv = loaded.authCodes?.[spec.id]
    if (fromEnv && typeof spec.environment === 'number') {
      out.push({
        id: spec.id,
        environment: spec.environment,
        authCode: fromEnv,
        codeSource: 'env',
        authCodeEnv: spec.authCodeEnv,
      })
      continue
    }
    const code = await resolver.resolve(spec.id, spec.environment, { refresh })
    log(
      `also instrumenting ${spec.id}: environment ${code.environmentName || code.environmentId} (env-${code.environmentId}) code from ${code.source}`,
    )
    out.push({
      id: spec.id,
      environment: code.environmentId,
      authCode: code.authCode,
      codeSource: code.source,
    })
  }
  return out
}

/** Turn a loaded scenario into a runnable one: code from the environment, or from the API. */
export async function prepare(
  loaded: LoadedScenario,
  resolver: CodeResolver,
  refresh: boolean,
  workspace?: string,
  log: (line: string) => void = (line) => console.error(line),
): Promise<RunnableScenario> {
  if (workspace) {
    // The preview environment is a snapshot, so this runs immediately before every session.
    const preview = await resolver.previewWorkspace(loaded.container.id, workspace)
    log(`workspace "${workspace}" previewed as env-${preview.environmentId}; no version created`)
    return {
      ...loaded,
      authCode: preview.authCode,
      container: { ...loaded.container, environment: preview.environmentId },
      containers: [
        {
          id: loaded.container.id,
          environment: preview.environmentId,
          authCode: preview.authCode,
          codeSource: preview.source,
        },
        ...(await resolveExtras(loaded, resolver, refresh, log)),
      ],
      environmentName: preview.environmentName,
      environmentType: preview.environmentType ?? 'workspace',
    }
  }
  if (loaded.container.authCodeEnv) return runnableFromEnv(loaded)
  const code = await resolver.resolve(loaded.container.id, loaded.container.environment, {
    refresh,
  })
  log(
    `environment ${code.environmentName || code.environmentId} (env-${code.environmentId}) code from ${code.source}`,
  )
  return {
    ...loaded,
    authCode: code.authCode,
    container: { ...loaded.container, environment: code.environmentId },
    containers: [
      {
        id: loaded.container.id,
        environment: code.environmentId,
        authCode: code.authCode,
        codeSource: code.source,
      },
      ...(await resolveExtras(loaded, resolver, refresh, log)),
    ],
    environmentName: code.environmentName,
    environmentType: code.environmentType,
  }
}
