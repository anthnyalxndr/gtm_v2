import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'

export const HitPolicySchema = z.enum(['dry', 'debug', 'live'])
export type HitPolicy = z.infer<typeof HitPolicySchema>

const selector = z.string().min(1)

export const StepSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('navigate'), url: z.string().url() }),
  z.object({ kind: z.literal('click'), selector }),
  z.object({ kind: z.literal('fill'), selector, value: z.string() }),
  z.object({ kind: z.literal('scroll'), y: z.number().int().positive().default(1000) }),
  z.object({ kind: z.literal('wait'), ms: z.number().int().positive() }),
  z.object({
    kind: z.literal('waitForEvent'),
    event: z.string().min(1),
    timeoutMs: z.number().int().positive().default(10_000),
    /** Wait until this many events with the name have started on the current page. */
    count: z.number().int().positive().default(1),
  }),
  z.object({ kind: z.literal('push'), data: z.record(z.unknown()) }),
])
export type Step = z.infer<typeof StepSchema>

const ContainerSchema = z.object({
  id: z.string().regex(/^GTM-[A-Z0-9]{5,10}$/, 'must look like GTM-XXXXXXX'),
  /** Environment number, or a name such as Live, Latest, or a custom environment. */
  environment: z.union([z.number().int().positive(), z.string().min(1)]),
  /**
   * Environment variable holding the authorization code. When omitted the code is
   * resolved through the Tag Manager API (gtm-client) and cached per user.
   */
  authCodeEnv: z.string().min(1).optional(),
})
export type ContainerSpec = z.infer<typeof ContainerSchema>

export const ConsentPathSchema = z.enum(['none', 'accept', 'decline', 'gpc'])
export type ConsentPath = z.infer<typeof ConsentPathSchema>

/**
 * The consent state a run exercises. `accept` and `decline` click the site's own banner
 * through a recorded driver; `gpc` sends the Global Privacy Control signal and clicks
 * nothing; `none` does neither. Pushing a Consent Mode update ourselves is not offered, so a
 * grant in a report always came from the page (ADR 0004).
 */
const ConsentSchema = z
  .object({
    path: ConsentPathSchema.default('none'),
    /**
     * Path, relative to the scenario file, of the driver module that clicks the banner. Same
     * shape as the scenario's `driver`, and also executed code.
     */
    driver: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    const clicksBanner = c.path === 'accept' || c.path === 'decline'
    if (clicksBanner && !c.driver) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['driver'],
        message: `path ${c.path} needs a driver that clicks the banner`,
      })
    }
    if (!clicksBanner && c.driver) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['driver'],
        message: `path ${c.path} clicks no banner, so it takes no driver`,
      })
    }
  })

export const ScenarioSchema = z
  .object({
    name: z.string().min(1),
    startUrl: z.string().url(),
    container: ContainerSchema,
    /**
     * Further GTM containers on the page to instrument. Each gets its own environment code and
     * debug build, and its events and hits stay under its own id in the report. The first
     * container stays the one the summary counts describe.
     */
    alsoInstrument: z.array(ContainerSchema).default([]),
    hits: HitPolicySchema.default('dry'),
    settleMs: z.number().int().nonnegative().default(1500),
    /** Which consent state the run exercises. Happens before `steps` or `driver`. */
    consent: ConsentSchema.default({}),
    steps: z.array(StepSchema).default([]),
    /**
     * Path, relative to the scenario file, of a module whose default export is
     * `async (page, ctx) => void`. Drives the session instead of `steps`. Executed code.
     */
    driver: z.string().min(1).optional(),
  })
  .refine((s) => !(s.driver && s.steps.length > 0), {
    message: 'use either steps or driver, not both',
    path: ['driver'],
  })
  .refine(
    (s) => {
      const ids = [s.container.id, ...s.alsoInstrument.map((c) => c.id)]
      return new Set(ids).size === ids.length
    },
    { message: 'each container may be named once', path: ['alsoInstrument'] },
  )
export type Scenario = z.infer<typeof ScenarioSchema>

/** A scenario read from disk, with the code taken from the environment when it names one. */
export type LoadedScenario = Scenario & {
  authCode?: string
  /** Codes read from the environment, per container id, for the containers that name one. */
  authCodes?: Record<string, string>
  /** Absolute path of the driver module when the scenario names one. */
  driverPath?: string
  /** Absolute path of the consent driver module when the consent path clicks a banner. */
  consentDriverPath?: string
}

/** A scenario the runner can execute: code present, environment numeric. */
/** One container the run instruments: its code resolved and its environment a number. */
export interface InstrumentedContainer {
  id: string
  environment: number
  authCode: string
  codeSource: 'env' | 'cache' | 'api'
  /** Named only when the code came from the environment, for the error message. */
  authCodeEnv?: string
}

export type RunnableScenario = Omit<LoadedScenario, 'authCode' | 'container'> & {
  authCode: string
  container: Scenario['container'] & { environment: number }
  /** Every container to instrument, the scenario's own first. */
  containers: InstrumentedContainer[]
  /** The environment's name and type in Tag Manager, when the API supplied the code. */
  environmentName?: string
  environmentType?: string
}

export class ScenarioError extends Error {}

function formatIssues(err: z.ZodError): string {
  return err.issues
    .map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`)
    .join('; ')
}

export function parseScenario(json: unknown): Scenario {
  const result = ScenarioSchema.safeParse(json)
  if (!result.success) throw new ScenarioError(`invalid scenario: ${formatIssues(result.error)}`)
  return result.data
}

export function resolveScenario(
  scenario: Scenario,
  env: Record<string, string | undefined>,
  scenarioDir = process.cwd(),
): LoadedScenario {
  const loaded: LoadedScenario = { ...scenario, authCodes: {} }
  for (const spec of [scenario.container, ...scenario.alsoInstrument]) {
    if (!spec.authCodeEnv) continue
    const authCode = env[spec.authCodeEnv]
    if (!authCode) {
      throw new ScenarioError(
        `environment variable ${spec.authCodeEnv} is not set (it must hold the GTM environment authorization code for ${spec.id})`,
      )
    }
    if (typeof spec.environment !== 'number') {
      throw new ScenarioError(
        `${spec.id}: environment must be a number when authCodeEnv is used; names need the API`,
      )
    }
    loaded.authCodes![spec.id] = authCode
    if (spec.id === scenario.container.id) loaded.authCode = authCode
  }
  if (scenario.driver) {
    loaded.driverPath = isAbsolute(scenario.driver)
      ? scenario.driver
      : resolve(scenarioDir, scenario.driver)
  }
  if (scenario.consent.driver) {
    loaded.consentDriverPath = resolve(scenarioDir, scenario.consent.driver)
  }
  return loaded
}

export async function loadScenario(
  path: string,
  env: Record<string, string | undefined> = process.env,
): Promise<LoadedScenario> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    throw new ScenarioError(`cannot read scenario ${path}: ${(err as Error).message}`)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (err) {
    throw new ScenarioError(`scenario ${path} is not valid JSON: ${(err as Error).message}`)
  }
  return resolveScenario(parseScenario(json), env, dirname(resolve(path)))
}

/** Finish a scenario that already has its code from the environment variable. */
export function runnableFromEnv(scenario: LoadedScenario): RunnableScenario {
  if (!scenario.authCode || typeof scenario.container.environment !== 'number') {
    throw new ScenarioError('scenario has no authorization code from the environment')
  }
  const missing = scenario.alsoInstrument.filter((c) => !scenario.authCodes?.[c.id])
  if (missing.length) {
    throw new ScenarioError(
      `no authorization code from the environment for ${missing.map((c) => c.id).join(', ')}; give each container an authCodeEnv or drop authCodeEnv so the API resolves them all`,
    )
  }
  return {
    ...scenario,
    authCode: scenario.authCode,
    container: { ...scenario.container, environment: scenario.container.environment },
    containers: [scenario.container, ...scenario.alsoInstrument].map((spec) => ({
      id: spec.id,
      environment: spec.environment as number,
      authCode: scenario.authCodes![spec.id]!,
      codeSource: 'env' as const,
      authCodeEnv: spec.authCodeEnv,
    })),
  }
}
