import { readFile, rm } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { BrowserContext, BrowserContextOptions, CDPSession, Frame, Page } from 'playwright'
import { contextOptionsFor, startEvidence } from './evidence'
import type { WatchChoice } from './driver'
import {
  CDP_QUESTION_MS,
  MONITOR_LOST_WARNING,
  BUSY_FRAME_WARNING,
  BUSY_WARNING,
  choiceOf,
  choiceWarnings,
  omittedWarnings,
  phaseWindows,
  type Click,
} from './phases'
import type { CookieSnapshot, Evidence, EvidenceFile, Phase, PhaseWindow } from './types'

/** The isolated world the click monitor lives in. Page scripts run in the main world. */
export const MONITOR_WORLD = 'consent-audit-click-monitor'
const BINDING = '__consentAuditClick'
const MARKER = '__consentAuditMonitor'

/**
 * The script that reports every click a frame receives. It runs in its own isolated world, which
 * shares the DOM with the page but none of its JavaScript, before any page script and in every
 * frame. The capture phase on the window comes first, so no handler of the page can act on a
 * click or stop it before it is reported, provided the script ran before the page's own.
 *
 * The site under audit is not trusted. A page that could reach the reporting function could
 * report a click that never happened, or replace it so the real click goes unreported, and move
 * the boundary without a warning. Nothing of the main world can reach this world, the binding is
 * exposed to this world only, and `isTrusted` cannot be forged from any world.
 *
 * What the page can still do is visible, so the monitor records it for `live()` to check:
 * - `early`: the script ran while the document was loading and before any script element. When
 *   it runs later (the CDP setup lost the first navigation and `runImmediately` installed it), a
 *   window capture listener the page added first could stop a click before the monitor saw it.
 * - `listening()`: `document.open()` erases every listener on the window, whichever world added
 *   it, without a new document, so the script does not run again and its globals survive. The
 *   probe dispatches an event of a type only this script knows to the same listener, and reports
 *   whether it answered. The probe is not a click, so the page sees nothing and nothing is counted.
 * - `healed`: a MutationObserver on the document sees `document.open()` remove its children and
 *   probes at once. If the listener is gone, it puts it back, marks the monitor healed and reports
 *   `lost`, so a page cannot erase it, hide a click, and navigate to a fresh monitor unnoticed.
 *   Healed is not whole: a listener the page added in the same task now comes first.
 * - `blank`: the document is a child frame's initial about:blank. Ad tags fill such friendly
 *   iframes with `document.open()` while the page loads, so their loss is reported apart, and
 *   counts only if a click of a consent wait lands in that frame.
 */
export function clickMonitorScript(
  probe = `consent-audit-probe-${randomBytes(8).toString('hex')}`,
): string {
  const marker = JSON.stringify(MARKER)
  return `(() => {
  if (globalThis[${marker}]) return;
  const probe = ${JSON.stringify(probe)};
  const early = document.readyState === 'loading' && document.scripts.length === 0;
  // A child frame's initial about:blank, which ad tags fill with document.open, write and close.
  // Recorded now: after document.open() the document takes the URL of the page that opened it.
  const blank = window !== window.top && location.href === 'about:blank';
  const report = (payload) => globalThis[${JSON.stringify(BINDING)}](payload);
  let heard = false;
  // A click on a label makes the browser click the label's control as well, in the same task,
  // with a copy of the click: the same time stamp, place, detail and trust. The copy is not a
  // second act, so it is not reported. Only the copy can share the time stamp of the label's click.
  // DOM methods are taken from the prototypes, never read through the element: an input named
  // "closest" replaces form.closest in every world, this one too. A lookup that still throws
  // gives no copy, so the click is reported.
  let relayed = null;
  const closest = Element.prototype.closest;
  const contains = Node.prototype.contains;
  const controlOf = Object.getOwnPropertyDescriptor(HTMLLabelElement.prototype, 'control').get;
  const relayOf = (e) => {
    try {
      const target = e.composedPath()[0];
      if (!(target instanceof Element)) return null;
      const label = closest.call(target, 'label');
      const control = label ? controlOf.call(label) : null;
      if (!control || contains.call(control, target)) return null;
      return { control, trusted: e.isTrusted, timeStamp: e.timeStamp, detail: e.detail, x: e.screenX, y: e.screenY };
    } catch {
      return null;
    }
  };
  const isRelay = (e) => !!relayed && e.composedPath()[0] === relayed.control &&
    e.isTrusted === relayed.trusted && e.timeStamp === relayed.timeStamp &&
    e.detail === relayed.detail && e.screenX === relayed.x && e.screenY === relayed.y;
  const onEvent = (e) => {
    if (e.type === probe) { heard = true; return; }
    // Only the primary button chooses; a right or middle press is not an act on the banner.
    if (e.type === 'pointerdown') { if (e.isTrusted && e.button === 0) report('pointerdown'); return; }
    if (isRelay(e)) { relayed = null; return; }
    const relay = relayOf(e);
    if (relay) {
      relayed = relay;
      // The copy comes before the task ends, so nothing is kept past it.
      setTimeout(() => { if (relayed === relay) relayed = null; }, 0);
    }
    // A click no press made, as Enter or Space on a button makes, has a detail of 0.
    report(e.isTrusted ? (e.detail === 0 ? 'key' : 'trusted') : 'scripted');
  };
  const install = () => {
    window.addEventListener('click', onEvent, true);
    window.addEventListener('pointerdown', onEvent, true);
    window.addEventListener(probe, onEvent, true);
  };
  const monitor = {
    early,
    healed: false,
    listening() {
      heard = false;
      window.dispatchEvent(new Event(probe));
      return heard;
    },
  };
  install();
  globalThis[${marker}] = monitor;
  // document.open() removes the document's children, which an observer sees in the microtask
  // after it, before another click can arrive. The observer is not a listener, so it survives.
  new MutationObserver(() => {
    if (monitor.listening()) return;
    install();
    monitor.healed = true;
    report(blank ? 'lost-blank' : 'lost');
  }).observe(document, { childList: true });
})()`
}

/** What `live()` asks the monitor world of the main frame. */
const LIVE_CHECK = `(() => {
  const m = globalThis[${JSON.stringify(MARKER)}];
  return !!m && m.early === true && m.healed === false && m.listening() === true &&
    typeof globalThis[${JSON.stringify(BINDING)}] === 'function';
})()`

/** The error that ends a run whose click monitor is not in place when the choice is about to be made. */
export const MONITOR_MISSING =
  "the tool's click monitor was not in place in the page from before the page's own scripts, so this run cannot say when the consent choice was made. Repeat the run"

export interface SessionEvidenceRecorder {
  /** For `newContext`, so every page the session opens is recorded. */
  contextOptions: Pick<BrowserContextOptions, 'recordVideo'>
  /**
   * Name the context the evidence comes from and start listening for clicks. Call it before
   * the context opens a page: gtm-preview's `onContext` hook is that moment.
   */
  attach(context: BrowserContext): Promise<void>
  /**
   * Whether the click monitor is running in the page's main frame now. The monitor is set up for
   * each page as the context opens it, alongside gtm-preview's first navigation, so this is how a
   * run knows the setup won before the clicks that matter. `timed-out` when the browser did not
   * answer within `CDP_QUESTION_MS`; a caller treats it as `missing`.
   */
  monitorLive(page: Page): Promise<LiveAnswer>
  /** Screenshot the page, save the cookie jar, and end the phase. */
  capture(phase: Phase, page: Page): Promise<void>
  /**
   * Watch the consent driver make its click. The last click the page receives from the driver
   * before GTM records the update is the choice, and it ends `before-consent`. A click that a
   * script makes counts only when there is no other.
   *
   * Given the page, it asks once the wait ends whether the click monitor still runs there. A page
   * that erased it during the wait (`document.open()`) could hide a click, so the report warns.
   */
  watchChoice(wait: Parameters<WatchChoice>[0], page?: Page): Promise<void>
  /** The consent driver has returned. Ends `before-consent` here if no choice was seen. */
  consentDriverDone(): void
  /** Close the context if it is open and write the manifest. */
  finish(): Promise<CapturedEvidence>
  /**
   * For a run that failed. Close the context and write the manifest for what was captured, and
   * return it. If nothing was, delete the video so the directory is empty again and the same
   * command can be run into it, and return undefined. Never throws, so the failure that led here
   * stays the one reported; a manifest it could not write is logged and also returns undefined.
   */
  abandon(log: (line: string) => void): Promise<CapturedEvidence | undefined>
}

/** What a finished bundle holds, for the report. */
export interface CapturedEvidence {
  files: Evidence['files']
  omitted: Evidence['omitted']
  cookies: Evidence['cookies']
  /** `manifest.json` itself, hashed after it was written. */
  manifest: EvidenceFile
  phases: PhaseWindow[]
  warnings: string[]
}

/** Start the evidence bundle of one run. Refuses a directory that is not empty. */
export async function startSessionEvidence(opts: {
  dir: string
  label: string
}): Promise<SessionEvidenceRecorder> {
  const { dir } = opts
  const bundle = await startEvidence(opts)
  const cookies: Evidence['cookies'] = {}
  const captured: { phase: Phase; at: number }[] = []
  const pages: Page[] = []
  let context: BrowserContext | undefined
  // When each click reached us. Hits are timed on arrival too, so the two are comparable.
  const clicks: Click[] = []
  const waits: Click[][] = []
  let driverDoneAt: number | undefined
  // A screenshot on disk means the bundle has started and needs its manifest.
  let wroteFile = false

  const windows = (): PhaseWindow[] => {
    const choice = choiceOf(waits)
    return phaseWindows(captured, choice.at ?? driverDoneAt)
  }

  // A browser that crashed leaves a video that never completes. Nobody could delete it and
  // retry before the command exits, so the manifest is written at once and names it as omitted.
  const close = async () => {
    await context?.close()
    return bundle.finish({ omitIncomplete: true })
  }

  const monitors = new Map<Page, Promise<Monitor | undefined>>()
  // A frame's monitor reported that the page erased its listener (it reinstalled it at once).
  let losses = 0
  // The documents of friendly iframes the page filled after they were created: their initial
  // about:blank was rewritten, as ad tags do, which matters only if the choice is clicked in one
  // of them, or if the page put a listener of its own ahead of the monitor there. Kept by
  // document, not frame: a frame keeps its id when it navigates, and its next document is whole.
  const rewrittenBlank = new Set<string>()
  // Those questions to CDP, still unanswered; a wait waits for them before it decides.
  const pending = new Set<Promise<void>>()
  // Those of them that got no answer in time, which a wait reports as a busy page.
  let frameTimeouts = 0
  // A rewritten frame went unanswered before a wait ended.
  let busyFrame = false
  // The check after a wait got no answer in time, twice.
  let busyPage = false
  // The document of each click, in the order of `clicks`, when CDP named it.
  const clickDocs: (string | undefined)[] = []
  const onClick: MonitorEvents = {
    click: (trusted, doc, kind) => {
      clicks.push({ at: Date.now(), trusted, ...(kind ? { kind } : {}) })
      clickDocs.push(doc)
    },
    lost: (doc, blank, pageListenerFirst) => {
      if (!blank || !doc) return void losses++
      rewrittenBlank.add(doc)
      // Only a capture listener the page added before the monitor put its own back can run ahead
      // of it and stop a click unseen, so it is asked about now. One added later runs after it.
      const asked = pageListenerFirst().then((answer) => {
        if (answer === 'yes') losses++
        if (answer === 'timed-out') frameTimeouts++
      })
      pending.add(asked)
      void asked.finally(() => pending.delete(asked))
    },
  }
  // Targets that have a monitor of their own, so a frame is never watched twice.
  const targets = new Set<string>()
  /**
   * A frame from another site runs in its own process when Chromium isolates sites (a headed run
   * does; the headless shell does not). It moves there when it navigates, not when it is attached,
   * and it is then a target of its own that the page's session does not reach.
   */
  const watchFrame = async (opened: BrowserContext, frame: Frame) => {
    if (!frame.parentFrame()) return
    // A frame in the page's process has no session of its own, and the page's covers it.
    const session = await opened.newCDPSession(frame).catch(() => undefined)
    if (!session) return
    const { targetInfo } = await session.send('Target.getTargetInfo')
    if (targets.has(targetInfo.targetId)) return void (await session.detach())
    targets.add(targetInfo.targetId)
    await startMonitor(session, onClick)
  }
  /** Set up the monitor in a page, and in each out-of-process frame it opens. */
  const watchPage = async (opened: BrowserContext, page: Page) => {
    const onFrame = (frame: Frame) => void watchFrame(opened, frame).catch(() => {})
    page.on('frameattached', onFrame)
    page.on('framenavigated', onFrame)
    return opened
      .newCDPSession(page)
      .then((session) => startMonitor(session, onClick))
      .catch(() => undefined)
  }

  // The click monitor stopped answering during a wait, so a click may have gone unseen.
  let monitorLost = false
  /**
   * Whether the monitor still runs after a wait. A choice that reloads the page leaves it between
   * documents for a moment, so a first no is asked again once the new document has started.
   */
  const stillLive = async (page: Page): Promise<LiveAnswer> => {
    if ((await recorder.monitorLive(page)) === 'live') return 'live'
    await page.waitForLoadState('domcontentloaded').catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 100))
    return recorder.monitorLive(page)
  }

  const recorder: SessionEvidenceRecorder = {
    contextOptions: contextOptionsFor(dir),

    async attach(opened) {
      context = opened
      bundle.attach(opened)
      opened.on('page', (page) => {
        pages.push(page)
        monitors.set(page, watchPage(opened, page))
      })
    },

    async monitorLive(page) {
      const monitor = await monitors.get(page)
      return monitor ? monitor.live() : 'missing'
    },

    async capture(phase, page) {
      await bundle.snapshot(page, phase)
      wroteFile = true
      const file = await bundle.cookies(page.context(), page.url(), phase)
      cookies[phase] = JSON.parse(await readFile(join(dir, file), 'utf8')) as CookieSnapshot
      captured.push({ phase, at: Date.now() })
    },

    async watchChoice(wait, page) {
      const before = clicks.length
      try {
        await wait()
      } finally {
        // Taken before anything is awaited, so a later click is not part of this wait.
        waits.push(clicks.slice(before))
        const docs = clickDocs.slice(before)
        await Promise.all(pending)
        // A loss up to now counts: the listener was back at once, but a listener of the page added
        // in the same task as document.open() comes before it and can stop a click. The check of
        // the main frame also asks CDP, after the reports sent before it.
        // A check that got no answer says the page was busy, not that it did anything to the
        // monitor, so it gets a warning of its own.
        const answer = page ? await stillLive(page) : 'live'
        if (answer === 'missing') monitorLost = true
        if (answer === 'timed-out') busyPage = true
        if (frameTimeouts > 0) busyFrame = true
        if (losses > 0) monitorLost = true
        // A rewritten friendly iframe counts only when a click of this wait landed in it.
        if (docs.some((d) => d !== undefined && rewrittenBlank.has(d))) monitorLost = true
      }
    },

    consentDriverDone() {
      driverDoneAt ??= Date.now()
    },

    async finish() {
      const { files, omitted } = await close()
      const body = await readFile(join(dir, 'manifest.json'))
      const manifest = {
        path: 'manifest.json',
        bytes: body.length,
        sha256: createHash('sha256').update(body).digest('hex'),
      }
      const choice = choiceOf(waits)
      const warnings = [
        ...omittedWarnings(omitted),
        ...(monitorLost ? [MONITOR_LOST_WARNING] : []),
        ...(busyPage ? [BUSY_WARNING] : []),
        ...(busyFrame ? [BUSY_FRAME_WARNING] : []),
        ...choiceWarnings({
          driverDone: driverDoneAt !== undefined,
          afterConsent: captured.some(({ phase }) => phase === 'after-consent'),
          choice,
        }),
      ]
      return { files, omitted, cookies, manifest, phases: windows(), warnings }
    },

    async abandon(log) {
      try {
        if (wroteFile) {
          const result = await recorder.finish()
          log(`the evidence captured before the failure is in ${dir}`)
          return result
        }
        await context?.close()
        const videos = await Promise.all(pages.map((page) => page.video()?.path()))
        await Promise.all(videos.map((path) => path && rm(path, { force: true })))
      } catch (err) {
        log(`the evidence in ${dir} is unfinished: ${err instanceof Error ? err.message : err}`)
      }
      return undefined
    },
  }
  return recorder
}

interface Monitor {
  /** Whether the monitor runs in the target's main frame now, within `CDP_QUESTION_MS`. */
  live(): Promise<LiveAnswer>
}

/** What a check of the monitor found. `timed-out` counts as `missing`. */
export type LiveAnswer = 'live' | 'missing' | 'timed-out'

/** `ask`, or `timed-out` if it has not answered within `CDP_QUESTION_MS`. */
async function withinLimit<T>(ask: Promise<T>): Promise<T | 'timed-out'> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<'timed-out'>((resolve) => {
    timer = setTimeout(() => resolve('timed-out'), CDP_QUESTION_MS)
  })
  try {
    return await Promise.race([ask, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * What a monitor reports, from any frame it runs in. `doc` names the document it came from, when
 * CDP knows it: the frame's id and the id of the monitor world's context in it, which a new
 * document of the same frame does not share.
 */
export interface MonitorEvents {
  /** A click, a trusted click no press made (`key`), or a trusted primary press (`pointerdown`). */
  click(trusted: boolean, doc: string | undefined, kind?: 'pointerdown' | 'key'): void
  /**
   * The page erased the monitor's listener in a document. It was put back in the same microtask.
   * `blank` when the document was a child frame's initial about:blank, as a friendly iframe's is.
   * `pageListenerFirst` asks CDP whether the frame's window holds a capture click or press
   * listener of the page, which would have been added ahead of the one the monitor put back. It
   * answers `yes` when it cannot tell, and `timed-out` when CDP gave no answer in
   * `CDP_QUESTION_MS`, so that a paused or busy frame cannot hold the run.
   */
  lost(
    doc: string | undefined,
    blank: boolean,
    pageListenerFirst: () => Promise<ListenerAnswer>,
  ): void
}

/** Whether a page listener may run ahead of the monitor: `timed-out` counts as `yes`. */
export type ListenerAnswer = 'yes' | 'no' | 'timed-out'

/**
 * Install the click monitor through a CDP session of one target: a binding that only the
 * monitor's world can call, and the script, for every new document and the current one.
 */
export async function startMonitor(session: CDPSession, events: MonitorEvents): Promise<Monitor> {
  // The newest context of the monitor's world in each frame, to ask it whether it runs.
  const worlds = new Map<string, number>()
  // And the frame of each of those contexts, to say where a click or a loss came from.
  const frameOf = new Map<number, string>()
  // The page's own world in each frame, whose listeners only a context of that world can list.
  const mainWorlds = new Map<string, number>()
  session.on('Runtime.executionContextCreated', ({ context }) => {
    const aux = context.auxData as { frameId?: string; isDefault?: boolean } | undefined
    const frameId = aux?.frameId
    if (aux?.isDefault && frameId) mainWorlds.set(frameId, context.id)
    if (context.name === MONITOR_WORLD && frameId) {
      worlds.set(frameId, context.id)
      frameOf.set(context.id, frameId)
    }
  })
  session.on('Runtime.bindingCalled', ({ name, payload, executionContextId }) => {
    if (name !== BINDING) return
    const frame = frameOf.get(executionContextId)
    const doc = frame === undefined ? undefined : `${frame}/${executionContextId}`
    if (payload === 'trusted' || payload === 'scripted') events.click(payload === 'trusted', doc)
    else if (payload === 'pointerdown' || payload === 'key') events.click(true, doc, payload)
    else if (payload === 'lost' || payload === 'lost-blank') {
      events.lost(doc, payload === 'lost-blank', () => pageCaptureListener(frame))
    }
  })
  // Sent together, not one after another: the setup races gtm-preview's first navigation, and
  // CDP runs a session's commands in order anyway. Without the Page domain enabled, the script
  // would not run in documents loaded later.
  await Promise.all([
    session.send('Page.enable'),
    session.send('Runtime.enable'),
    session.send('Runtime.addBinding', { name: BINDING, executionContextName: MONITOR_WORLD }),
    session.send('Page.addScriptToEvaluateOnNewDocument', {
      source: clickMonitorScript(),
      worldName: MONITOR_WORLD,
      runImmediately: true,
    }),
  ])
  /** Whether the frame's window holds a capture listener of the page, within the time limit. */
  const pageCaptureListener = (frame: string | undefined): Promise<ListenerAnswer> =>
    withinLimit(askListeners(frame))
  /** The question itself; true if the answer cannot be had. */
  const askListeners = async (frame: string | undefined): Promise<ListenerAnswer> => {
    const contextId = frame === undefined ? undefined : mainWorlds.get(frame)
    if (contextId === undefined) return 'yes'
    try {
      // `window` cannot be redefined by the page, so evaluating it runs none of the page's code.
      const { result } = await session.send('Runtime.evaluate', { expression: 'window', contextId })
      if (!result.objectId) return 'yes'
      const { listeners } = await session.send('DOMDebugger.getEventListeners', {
        objectId: result.objectId,
      })
      await session.send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => {})
      // A press is reported too, so a listener that could stop it counts as well.
      const first = listeners.some(
        (l) => l.useCapture && (l.type === 'click' || l.type === 'pointerdown'),
      )
      return first ? 'yes' : 'no'
    } catch {
      return 'yes'
    }
  }
  /** The check itself, with no time limit. */
  const askLive = async (): Promise<LiveAnswer> => {
    try {
      const { frameTree } = await session.send('Page.getFrameTree')
      const contextId = worlds.get(frameTree.frame.id)
      if (contextId === undefined) return 'missing'
      const { result } = await session.send('Runtime.evaluate', {
        expression: LIVE_CHECK,
        contextId,
        returnByValue: true,
      })
      return result.value === true ? 'live' : 'missing'
    } catch {
      return 'missing'
    }
  }
  return {
    // A paused or busy frame may never answer, and a run must not wait for it forever.
    live: () => withinLimit(askLive()),
  }
}
