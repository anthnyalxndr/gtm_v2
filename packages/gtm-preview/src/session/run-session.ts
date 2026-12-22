import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
} from 'playwright'
import type { RunnableScenario } from '../scenario/schema'
import type { RawSession } from '../report/parse-records'
import type { Hit, HookName } from '../report/types'
import { debugQueueInitScript, newChannelNames, type RawDataLayerPush } from './debug-queue'
import { decideHit, parseHit } from './hit-policy'
import {
  containerRequestId,
  isGoogleTagRequest,
  redactAuthCode,
  toDebugBuildUrl,
  toGoogleTagDebugUrl,
} from './preview-url'
import { driverContext, loadDriver, runDriver, type DriverContext } from './driver'
import { openRecordChannel, type RecordChannel } from './record-channel'
import { RecordStream } from './record-stream'
import { executeStep } from './steps'

/** Playwright's recorder is the same private call `playwright codegen --output` uses. */
async function enableRecorder(context: unknown, outputFile: string): Promise<void> {
  const c = context as { _enableRecorder?: (p: Record<string, unknown>) => Promise<void> }
  if (typeof c._enableRecorder !== 'function') {
    throw new Error(
      'this Playwright version has no recorder API; upgrade playwright or record without --driver-out',
    )
  }
  await c._enableRecorder({ language: 'javascript', mode: 'recording', outputFile })
}

export interface RunOptions {
  headless?: boolean
  log?: (line: string) => void
  /**
   * After the start URL loads (and any steps or driver run), call page.pause() so the
   * Playwright Inspector opens. Needs a headed browser. The session ends when the person
   * presses Resume or closes the window.
   */
  pause?: boolean
  /**
   * Turn on Playwright's recorder for the whole session and write the generated code (the
   * "Node.js Library" shape) to this file. Actions performed by steps or a driver are
   * recorded too, which is how this is tested headless.
   */
  recordTo?: string

  // Hooks, in the order they apply. Each function is awaited. When one fails, or the browser
  // refuses `contextOptions`, the run ends there: `runSession` resolves with what was captured,
  // `failedHook` names the hook, the first entry in `errors` is its message, and no later hook
  // runs. A rejected container, step or driver still makes `runSession` reject.

  /**
   * Options for the browser context, such as `extraHTTPHeaders` or `recordVideo`. A HAR recorded
   * with `recordHar` holds the container's authorization code in the debug build's response body
   * unless it sets `content: 'omit'`; the code is redacted only from what `runSession` returns.
   */
  contextOptions?: BrowserContextOptions
  /**
   * Scripts that run in every page before the page's own, added before the first page opens. One
   * that throws or does not parse is not reported: the run goes on as if it had worked, so check
   * its effect from `afterLoad` when it matters.
   */
  initScripts?: readonly string[]
  /** Runs once the context is open and before it has a page. */
  onContext?: (context: BrowserContext) => Promise<void> | void
  /** Runs once the start URL has loaded and before the first step or the flow driver. */
  afterLoad?: (page: Page, ctx: DriverContext) => Promise<void> | void
  /**
   * Runs once the steps or the flow driver are done and the session has settled, before the
   * context closes. What the page does during it is still captured. Skipped when a person
   * closed the window during `pause`, since there is no page left.
   */
  beforeClose?: (page: Page) => Promise<void> | void
}

/** Google refused one or more containers, which means their authorization codes are wrong. */
export class ContainerLoadError extends Error {
  constructor(
    message: string,
    /** Public ids of every container that was refused. */
    public readonly rejected: readonly string[],
  ) {
    super(message)
  }
}

/**
 * A caller's hook failed. `runSession` catches it and resolves with `failedHook` set to `hook`
 * and the message first in `errors`, so a caller sees this class only through its own code.
 */
export class HookError extends Error {
  constructor(
    public readonly hook: HookName,
    cause: unknown,
  ) {
    const message = cause instanceof Error ? cause.message : String(cause)
    super(`the ${hook} hook failed and ended the run: ${message}`, { cause })
  }
}

async function runHook<T>(name: HookName, hook: () => Promise<T> | T): Promise<T> {
  try {
    return await hook()
  } catch (err) {
    throw new HookError(name, err)
  }
}

/**
 * Drive one scenario in a fresh Chromium context and return everything captured, with the
 * authorization code redacted from every string. The context is closed before this resolves, so
 * files it writes on close, such as a video, are complete.
 */
export async function runSession(
  scenario: RunnableScenario,
  opts: RunOptions = {},
): Promise<RawSession> {
  const log = opts.log ?? (() => {})
  const hits: Hit[] = []
  const errors: string[] = []
  const stream = new RecordStream()
  const dataLayer: RawDataLayerPush[] = []
  // Every container the scenario names, by id, and the status each request came back with.
  const instrumented = new Map(scenario.containers.map((c) => [c.id, c]))
  const statusById = new Map<string, number>()
  const unnamed = new Set<string>()
  const primary = scenario.container.id
  let startUrlLoaded = false

  const redactSession = (): RawSession => {
    const { records } = stream
    // Only the debug build emits per-event records. It pauses on CONTAINER_STARTING only when the
    // page carries a debug signal; without one it runs straight through and still emits.
    const debugBuildLoaded = records.some((r) => r.messageType === 'EVENT_STARTED')
    // A run that a hook ended before the start URL loaded says nothing about the page.
    if (startUrlLoaded) {
      for (const container of scenario.containers) {
        if (statusById.has(container.id)) continue
        errors.push(
          `the page never requested container ${container.id}; the scenario expected ${scenario.containers.map((c) => c.id).join(', ')} at ${scenario.startUrl}`,
        )
      }
      if (!debugBuildLoaded) errors.push('no EVENT_STARTED records: the debug build did not run')
    }
    const redact = <T>(v: T): T =>
      JSON.parse(redactAuthCode(JSON.stringify(v), scenario.authCode)) as T
    return redact({ records, hits, dataLayer, errors, debugBuildLoaded })
  }

  const browser: Browser = await chromium.launch({ headless: opts.headless ?? true })
  let context: BrowserContext | undefined
  try {
    const { contextOptions, onContext, afterLoad, beforeClose } = opts
    context = contextOptions
      ? await runHook('contextOptions', () => browser.newContext(contextOptions))
      : await browser.newContext()
    for (const script of opts.initScripts ?? []) await context.addInitScript(script)
    if (onContext) {
      const opened = context
      await runHook('onContext', () => onContext(opened))
    }
    if (opts.recordTo) await enableRecorder(context, opts.recordTo)
    const page = await context.newPage()
    const ctx = driverContext(page, stream, log)

    // Records stream to Node as they happen so a navigation cannot lose them. The page is not
    // trusted: the hook in its world hands each record to an isolated world it cannot reach, and
    // only that world can call the binding. Both halves are in place before the first navigation.
    const names = newChannelNames()
    await page.addInitScript(debugQueueInitScript(names))
    const channel: RecordChannel = await openRecordChannel(context, page, names, {
      item: (item) => {
        if (item.kind === 'record') stream.push(item.value)
        else dataLayer.push(item.value)
      },
      warn: (message) => errors.push(message),
    })
    // Every frame is asked whether the channel still works there, once the start URL has loaded
    // and again at the end, which also hands off anything a frame still held. Each warning once.
    const checkChannel = async (moment: string) => {
      for (const frame of await channel.check()) {
        const where = frame.main ? 'the page' : frame.where
        const from = frame.main ? 'from it' : 'from that frame'
        const message =
          frame.held === undefined
            ? `the tool's debug record channel was not working in ${where} ${moment}, so debug records ${from} may be missing`
            : `the tool's debug record channel still held items in ${where} ${moment} that it could not hand off, so debug records ${from} may be missing`
        if (!errors.includes(message)) errors.push(message)
      }
    }

    // Nothing may reach Tag Assistant.
    await page.route(/https:\/\/www\.googletagmanager\.com\/debug\/(bootstrap|badge)/, (route) =>
      route.abort(),
    )

    // Every Google tag the page loads (gtag.js, destinations) gets its debug build too, so
    // the hits it sends are recorded with the event that caused them. No code is needed.
    await page.route(
      (url) => isGoogleTagRequest(url.toString()),
      (route) => route.continue({ url: toGoogleTagDebugUrl(route.request().url()) }),
    )

    // The site's snippet asks for the plain container; hand it the environment's debug build.
    // A container the scenario does not name loads its production build, which reports
    // nothing, so it is called out rather than left to look like a container with no tags.
    await page.route(
      (url) => containerRequestId(url.toString()) !== undefined,
      async (route) => {
        const id = containerRequestId(route.request().url())!
        const container = instrumented.get(id)
        if (!container) {
          if (!unnamed.has(id)) {
            unnamed.add(id)
            errors.push(
              `container ${id} is on the page but the scenario does not name it, so it loaded its production build and reported nothing; add it to alsoInstrument to see its tags`,
            )
          }
          return route.continue()
        }
        const target = toDebugBuildUrl(route.request().url(), {
          authCode: container.authCode,
          environment: container.environment,
        })
        const response = await route.fetch({ url: target })
        statusById.set(id, response.status())
        if (response.status() !== 200) {
          errors.push(`container ${id} request returned HTTP ${response.status()}`)
        }
        await route.fulfill({ response })
      },
    )

    // Vendor hits: record every attempt and apply the policy.
    await page.route(
      (url) => parseHit(url.toString()) !== null,
      async (route) => {
        const request = route.request()
        const parsed = parseHit(request.url(), request.postData())
        const decision = decideHit(request.url(), scenario.hits)
        if (parsed) {
          hits.push({
            at: Date.now(),
            vendor: parsed.vendor,
            host: parsed.host,
            path: parsed.path,
            params: parsed.params,
            eventName: parsed.eventName,
            outcome:
              decision.action === 'abort'
                ? 'aborted'
                : decision.marked
                  ? 'sent_marked_debug'
                  : 'sent',
          })
        }
        if (decision.action === 'abort') return route.abort()
        return route.continue(decision.url !== request.url() ? { url: decision.url } : {})
      },
    )

    // Load the driver before the browser does anything so a bad module fails fast.
    const driver = scenario.driverPath ? await loadDriver(scenario.driverPath) : undefined
    const failIfContainerRejected = () => {
      const rejected = scenario.containers.filter((c) => (statusById.get(c.id) ?? 200) !== 200)
      if (rejected.length === 0) return
      throw new ContainerLoadError(
        rejected
          .map(
            (c) =>
              `container ${c.id} env-${c.environment} returned HTTP ${statusById.get(c.id)}; check the authorization code${c.authCodeEnv ? ` in ${c.authCodeEnv}` : ''}`,
          )
          .join('. '),
        rejected.map((c) => c.id),
      )
    }
    const waitForContainerStatus = async (timeoutMs = 5000) => {
      const until = Date.now() + timeoutMs
      while (!statusById.has(primary) && Date.now() < until) await page.waitForTimeout(50)
    }

    log(`opening ${scenario.startUrl}`)
    await page.goto(scenario.startUrl, { waitUntil: 'load' })
    startUrlLoaded = true
    await checkChannel('after it loaded')
    // A rejected container request (wrong or rotated code) must fail before any step runs,
    // otherwise a waitForEvent timeout would mask it.
    await waitForContainerStatus()
    failIfContainerRejected()
    try {
      if (afterLoad) await runHook('afterLoad', () => afterLoad(page, ctx))
      if (driver && scenario.driverPath) {
        log(`driver: ${scenario.driverPath}`)
        await runDriver(driver, scenario.driverPath, page, ctx)
      }
      for (const [index, step] of scenario.steps.entries()) {
        log(`step ${index}: ${step.kind}`)
        await executeStep(page, step, index)
      }
    } catch (err) {
      failIfContainerRejected()
      throw err
    }
    if (opts.pause) {
      log(
        'paused: click through the site; press Resume in the Inspector or close the window when done',
      )
      // page.pause() rejects when the page is closed; either way the session is over.
      await page.pause().catch(() => {})
      if (page.isClosed()) {
        if (scenario.settleMs > 0) await new Promise((r) => setTimeout(r, scenario.settleMs))
        return redactSession()
      }
    }
    if (scenario.settleMs > 0) await page.waitForTimeout(scenario.settleMs)
    await checkChannel('when the session ended')
    if (beforeClose) await runHook('beforeClose', () => beforeClose(page))
    return redactSession()
  } catch (err) {
    if (!(err instanceof HookError)) throw err
    errors.unshift(err.message)
    return { ...redactSession(), failedHook: err.hook }
  } finally {
    // browser.close() alone returns while files the context writes are still being finished.
    try {
      await context?.close()
    } finally {
      await browser.close()
    }
  }
}
