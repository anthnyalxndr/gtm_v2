import type { BrowserContext, CDPSession, Frame, Page } from 'playwright'
import {
  CHANNEL_STATE,
  isolatedChannelScript,
  type ChannelNames,
  type EmittedItem,
} from './debug-queue'

/** How long a question to the browser about the channel may take before it counts as no. */
const CHANNEL_QUESTION_MS = 3000
/** How long to wait before asking a frame that did not answer once more, as it may be loading. */
const RETRY_MS = 200

export interface RecordChannelEvents {
  item(item: EmittedItem): void
  /** A warning for the session's `errors`. It never names the channel's world or binding. */
  warn(message: string): void
}

/**
 * A frame in which the two halves of the channel did not reach each other, or in which items were
 * still waiting after the check asked for them.
 */
export interface BrokenFrame {
  /** The page's main frame. */
  main: boolean
  /** How a warning names the frame, for example "a frame of https://example.com". */
  where: string
  /** Items the frame still held, when its halves answered. Absent when they did not. */
  held?: number
}

export interface RecordChannel {
  /**
   * Ask every frame of the page, in its process and in any other, whether the two halves of the
   * channel still reach each other there, and return those where they do not. Asking also hands
   * off what a frame still holds, so items a busy page left waiting reach Node by then. A frame
   * that does not answer is asked once more, since it may have been between documents.
   */
  check(): Promise<BrokenFrame[]>
}

/** How a warning names a frame from its origin. A sandboxed frame has an opaque origin. */
export function frameName(origin: string | undefined): string {
  if (origin === undefined) return 'a frame of an unknown origin'
  if (origin === '' || origin === 'null' || origin === '://') {
    return 'a sandboxed frame with an opaque origin'
  }
  return `a frame of ${origin}`
}

/** One CDP target's half of the channel: its session, and its isolated world in each frame. */
interface Target {
  session: CDPSession
  /** The newest context of the isolated world in each frame, with its origin. */
  worlds: Map<string, { id: number; origin: string }>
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
 * every frame before its scripts run. Popups opened by the page get neither half.
 */
export async function openRecordChannel(
  context: BrowserContext,
  page: Page,
  names: ChannelNames,
  events: RecordChannelEvents,
): Promise<RecordChannel> {
  const targetIds = new Set<string>()
  // Frames already warned about for dropped items, so one frame gives one warning.
  const dropWarned = new Set<string>()
  // The page's main frame keeps its id across navigations, and the warnings call it "the page".
  let mainFrameId: string | undefined
  const warnDropped = (main: boolean, origin: string | undefined) => {
    const where = main ? 'the page' : frameName(origin)
    if (dropWarned.has(where)) return
    dropWarned.add(where)
    events.warn(
      `some debug records or dataLayer pushes in ${where} were dropped, because the page pushed more than the tool could hold while they waited to be handed off, or pushed them with almost no stack left`,
    )
  }
  const targets: Target[] = []
  // Frames already warned about, so one late frame gives one warning.
  const warned = new Set<string>()

  /** Install the isolated half in one target and pass on what it sends. */
  const install = async (session: CDPSession, isPage = false): Promise<Target> => {
    const worlds = new Map<string, { id: number; origin: string }>()
    const origins = new Map<number, string>()
    const frameOf = new Map<number, string>()
    // The item numbers each context passed on. An item the main world handed off again, because
    // it did not see that Node had it, comes with the same number and is dropped.
    const seen = new Map<number, Set<number>>()
    // Late is decided here, not by the page: a world created while the script was being added
    // comes from `runImmediately`, in a document whose scripts may already have run. Only a world
    // created afterwards, for a new document, ran before that document's scripts. A world whose
    // creation was never seen counts as late too.
    let installing = true
    const late = new Set<number>()
    session.on('Runtime.executionContextCreated', ({ context: created }) => {
      const aux = created.auxData as { frameId?: string } | undefined
      if (created.name !== names.world || !aux?.frameId) return
      worlds.set(aux.frameId, { id: created.id, origin: created.origin })
      origins.set(created.id, created.origin)
      frameOf.set(created.id, aux.frameId)
      if (installing) late.add(created.id)
    })
    session.on('Runtime.bindingCalled', ({ name, payload, executionContextId }) => {
      if (name !== names.binding) return
      const parsed = parsePayload(payload)
      if (!parsed) return
      let numbers = seen.get(executionContextId)
      if (!numbers) seen.set(executionContextId, (numbers = new Set()))
      if (numbers.has(parsed.seq)) return
      numbers.add(parsed.seq)
      if (late.has(executionContextId) || !origins.has(executionContextId)) {
        const where = frameName(origins.get(executionContextId))
        if (!warned.has(where)) {
          warned.add(where)
          events.warn(
            `debug records from ${where} came through a channel set up after that frame's own scripts ran, so that frame could have dropped or altered them`,
          )
        }
      }
      if (parsed.item.kind === 'dropped') {
        const main = isPage && frameOf.get(executionContextId) === mainFrameId
        warnDropped(main, origins.get(executionContextId))
      } else events.item(parsed.item)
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
    const target = { session, worlds }
    targets.push(target)
    return target
  }

  const watchFrame = async (frame: Frame) => {
    if (!frame.parentFrame()) return
    // A frame in the page's process has no session of its own, and the page's covers it.
    const session = await context.newCDPSession(frame).catch(() => undefined)
    if (!session) return
    const { targetInfo } = await session.send('Target.getTargetInfo')
    if (targetIds.has(targetInfo.targetId)) return void (await session.detach())
    targetIds.add(targetInfo.targetId)
    await install(session)
  }
  const onFrame = (frame: Frame) => void watchFrame(frame).catch(() => {})
  page.on('frameattached', onFrame)
  page.on('framenavigated', onFrame)

  const pageTarget = await install(await context.newCDPSession(page), true)
  try {
    const { frameTree } = (await pageTarget.session.send('Page.getFrameTree')) as {
      frameTree: FrameTree
    }
    mainFrameId = frameTree.frame.id
  } catch {
    // Without it, the main frame is named by its origin like any other.
  }

  /** The frame tree of one target, or undefined when the target is gone. */
  const treeOf = async (target: Target): Promise<FrameTree | undefined> => {
    try {
      return ((await target.session.send('Page.getFrameTree')) as { frameTree: FrameTree })
        .frameTree
    } catch {
      return undefined
    }
  }

  /** Every frame, of every target, where a ping found no answer or items still held, by frame id. */
  const askAll = async () => {
    const broken = new Map<string, BrokenFrame>()
    const trees = await Promise.all(targets.map(treeOf))
    // A frame in another process is the root of its own target, and is asked there only.
    const roots = new Set(trees.slice(1).flatMap((tree) => (tree ? [tree.frame.id] : [])))
    for (const [i, target] of targets.entries()) {
      const tree = trees[i]
      if (!tree) continue
      const walk = async (node: FrameTree, isRoot: boolean) => {
        const { id } = node.frame
        if (!isRoot && roots.has(id)) return
        const world = target.worlds.get(id)
        const answer = world && (await ping(target.session, world.id))
        const main = i === 0 && isRoot
        const where = frameName(world?.origin ?? node.frame.securityOrigin)
        if (!answer) broken.set(id, { main, where })
        else {
          if (answer.held > 0) broken.set(id, { main, where, held: answer.held })
          if (answer.dropped > 0) warnDropped(main, world?.origin ?? node.frame.securityOrigin)
        }
        for (const child of node.childFrames ?? []) await walk(child, false)
      }
      await walk(tree, true)
    }
    return broken
  }

  return {
    async check() {
      const first = await withinLimit(askAll(), undefined)
      if (first?.size === 0) return []
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
      const again = await withinLimit(askAll(), undefined)
      // No answer in time at all says the page's frames cannot be vouched for.
      if (!first || !again) return [{ main: true, where: 'the page' }]
      return [...first.keys()].filter((id) => again.has(id)).map((id) => again.get(id)!)
    },
  }
}

interface FrameTree {
  frame: { id: string; securityOrigin?: string }
  childFrames?: FrameTree[]
}

/**
 * The main-world half's answer to the isolated world's ping in one frame: how many items it still
 * holds and how many it dropped. Undefined when it does not answer.
 */
async function ping(
  session: CDPSession,
  contextId: number,
): Promise<{ held: number; dropped: number } | undefined> {
  try {
    const { result } = await session.send('Runtime.evaluate', {
      expression: `globalThis[${JSON.stringify(CHANNEL_STATE)}]?.ping?.() ?? null`,
      contextId,
      returnByValue: true,
    })
    return parseAnswer(result.value)
  } catch {
    return undefined
  }
}

/** A ping's answer, "<held> <dropped>", or undefined when it is not one. */
export function parseAnswer(value: unknown): { held: number; dropped: number } | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^(\d+) (\d+)$/.exec(value)
  return match ? { held: Number(match[1]), dropped: Number(match[2]) } : undefined
}

/** `ask`, or `otherwise` if it has not answered within `CHANNEL_QUESTION_MS`. */
async function withinLimit<T, U>(ask: Promise<T>, otherwise: U): Promise<T | U> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<U>((resolve) => {
    timer = setTimeout(() => resolve(otherwise), CHANNEL_QUESTION_MS)
  })
  try {
    return await Promise.race([ask, late])
  } finally {
    clearTimeout(timer)
  }
}

/** What the isolated world passes on: a record, a push, or how many items the page's half dropped. */
export type ChannelItem = EmittedItem | { kind: 'dropped'; count: number }

/** An item as the isolated world passed it on, with its number, or undefined when it is not one. */
export function parsePayload(payload: string): { seq: number; item: ChannelItem } | undefined {
  const cut = payload.indexOf('\n')
  if (cut <= 0) return undefined
  const seq = Number(payload.slice(0, cut))
  if (!Number.isSafeInteger(seq) || seq < 0) return undefined
  const item = parseItem(payload.slice(cut + 1))
  return item ? { seq, item } : undefined
}

/** An item's JSON, or undefined when it is not a record, a dataLayer push or a count of drops. */
export function parseItem(text: string): ChannelItem | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const { kind, value } = parsed as { kind?: unknown; value?: unknown }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  if (kind === 'dropped') {
    const { count } = value as { count?: unknown }
    return Number.isSafeInteger(count) && (count as number) > 0
      ? { kind, count: count as number }
      : undefined
  }
  if (kind === 'record') return { kind, value: value as EmittedItem['value'] } as EmittedItem
  if (kind === 'dataLayer') return { kind, value: value as EmittedItem['value'] } as EmittedItem
  return undefined
}
