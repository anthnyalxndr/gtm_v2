import type { BrowserContext, CDPSession, Frame, Page } from 'playwright'
import {
  CHANNEL_STATE,
  LATE_NOTICE,
  isolatedChannelScript,
  type ChannelNames,
  type EmittedItem,
} from './debug-queue'

/** How long a question to the browser about the channel may take before it counts as no. */
const CHANNEL_QUESTION_MS = 3000

export interface RecordChannelEvents {
  item(item: EmittedItem): void
  /** A warning for the session's `errors`. It never names the channel's world or binding. */
  warn(message: string): void
}

export interface RecordChannel {
  /** Whether the isolated half runs in the page's main frame and has met the main-world half. */
  live(): Promise<boolean>
}

/**
 * Open the isolated-world half of the record channel for `page`, through a CDP session of its
 * own: the binding, which only that world can call, and the script, for every new document and
 * the current one. Await it before the page's first navigation so the script runs before the
 * page's own in every document of the page's process. A frame that Chromium puts in another
 * process (a headed run isolates sites; the headless shell does not) is a target of its own, and
 * gets a session of its own when it attaches or navigates, which may be after its scripts ran.
 *
 * The main-world half is `debugQueueInitScript`, added with `page.addInitScript`, which reaches
 * every frame before its scripts run.
 */
export async function openRecordChannel(
  context: BrowserContext,
  page: Page,
  names: ChannelNames,
  events: RecordChannelEvents,
): Promise<RecordChannel> {
  const targets = new Set<string>()
  // Origins already warned about, so one late frame gives one warning.
  const warned = new Set<string>()

  /** Install the isolated half in one target and pass on what it sends. */
  const install = async (session: CDPSession) => {
    // The isolated world's newest context in each frame, and each context's origin and lateness.
    const worlds = new Map<string, number>()
    const origins = new Map<number, string>()
    // Late is decided here, not by the page: a world created while the script was being added
    // comes from `runImmediately`, in a document whose scripts may already have run. Only a world
    // created afterwards, for a new document, ran before that document's scripts. The script's
    // own notice counts too, and so does a world whose creation was never seen.
    let installing = true
    const late = new Set<number>()
    session.on('Runtime.executionContextCreated', ({ context: created }) => {
      const aux = created.auxData as { frameId?: string } | undefined
      if (created.name !== names.world || !aux?.frameId) return
      worlds.set(aux.frameId, created.id)
      origins.set(created.id, created.origin)
      if (installing) late.add(created.id)
    })
    session.on('Runtime.bindingCalled', ({ name, payload, executionContextId }) => {
      if (name !== names.binding) return
      if (payload === LATE_NOTICE) return void late.add(executionContextId)
      const item = parseItem(payload)
      if (!item) return
      if (late.has(executionContextId) || !origins.has(executionContextId)) {
        const origin = origins.get(executionContextId) ?? 'an unknown origin'
        if (!warned.has(origin)) {
          warned.add(origin)
          events.warn(
            `debug records from a frame of ${origin} came through a channel set up after that frame's own scripts ran, so that frame could have dropped or altered them`,
          )
        }
      }
      events.item(item)
    })
    // Sent together; CDP runs a session's commands in order. Without the Page domain enabled the
    // script would not run in documents loaded later.
    await Promise.all([
      session.send('Page.enable'),
      session.send('Runtime.enable'),
      session.send('Runtime.addBinding', {
        name: names.binding,
        executionContextName: names.world,
      }),
      session.send('Page.addScriptToEvaluateOnNewDocument', {
        source: isolatedChannelScript(names),
        worldName: names.world,
        runImmediately: true,
      }),
    ])
    // CDP sends a command's events before its answer, so every world `runImmediately` made is
    // already marked.
    installing = false
    return worlds
  }

  const watchFrame = async (frame: Frame) => {
    if (!frame.parentFrame()) return
    // A frame in the page's process has no session of its own, and the page's covers it.
    const session = await context.newCDPSession(frame).catch(() => undefined)
    if (!session) return
    const { targetInfo } = await session.send('Target.getTargetInfo')
    if (targets.has(targetInfo.targetId)) return void (await session.detach())
    targets.add(targetInfo.targetId)
    await install(session)
  }
  const onFrame = (frame: Frame) => void watchFrame(frame).catch(() => {})
  page.on('frameattached', onFrame)
  page.on('framenavigated', onFrame)

  const session = await context.newCDPSession(page)
  const worlds = await install(session)

  const askLive = async (): Promise<boolean> => {
    try {
      const { frameTree } = await session.send('Page.getFrameTree')
      const contextId = worlds.get(frameTree.frame.id)
      if (contextId === undefined) return false
      const { result } = await session.send('Runtime.evaluate', {
        expression: `globalThis[${JSON.stringify(CHANNEL_STATE)}]?.connected === true`,
        contextId,
        returnByValue: true,
      })
      return result.value === true
    } catch {
      return false
    }
  }
  return {
    async live() {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), CHANNEL_QUESTION_MS)
      })
      try {
        return await Promise.race([askLive(), late])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

/** An item as the isolated world passed it on, or undefined when it is not one. */
export function parseItem(payload: string): EmittedItem | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const { kind, value } = parsed as { kind?: unknown; value?: unknown }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  if (kind === 'record') return { kind, value: value as EmittedItem['value'] } as EmittedItem
  if (kind === 'dataLayer') return { kind, value: value as EmittedItem['value'] } as EmittedItem
  return undefined
}
