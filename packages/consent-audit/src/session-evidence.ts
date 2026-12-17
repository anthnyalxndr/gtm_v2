import { readFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { BrowserContext, BrowserContextOptions, CDPSession, Frame, Page } from 'playwright'
import { contextOptionsFor, startEvidence } from './evidence'
import type { WatchChoice } from './driver'
import { choiceOf, choiceWarnings, omittedWarnings, phaseWindows, type Click } from './phases'
import type { CookieSnapshot, Evidence, EvidenceFile, Phase, PhaseWindow } from './types'

/** The isolated world the click monitor lives in. Page scripts run in the main world. */
export const MONITOR_WORLD = 'consent-audit-click-monitor'
const BINDING = '__consentAuditClick'
const MARKER = '__consentAuditMonitor'

/**
 * The script that reports every click a frame receives. It runs in its own isolated world, which
 * shares the DOM with the page but none of its JavaScript, before any page script and in every
 * frame. The capture phase on the window comes first, so no handler of the page can act on a
 * click or stop it before it is reported.
 *
 * The site under audit is not trusted. A page that could reach the reporting function could
 * report a click that never happened, or replace it so the real click goes unreported, and move
 * the boundary without a warning. Nothing of the main world can reach this world, the binding is
 * exposed to this world only, and `isTrusted` cannot be forged from any world.
 */
export function clickMonitorScript(): string {
  return `(() => {
  if (globalThis[${JSON.stringify(MARKER)}]) return;
  globalThis[${JSON.stringify(MARKER)}] = true;
  window.addEventListener('click', (e) => {
    globalThis[${JSON.stringify(BINDING)}](e.isTrusted ? 'trusted' : 'scripted');
  }, true);
})()`
}

/** The error that ends a run whose click monitor is not running when the choice is about to be made. */
export const MONITOR_MISSING =
  "the tool's click monitor was not running in the page before the consent choice, so this run cannot say when the choice was made. Repeat the run"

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
   * run knows the setup won before the clicks that matter.
   */
  monitorLive(page: Page): Promise<boolean>
  /** Screenshot the page, save the cookie jar, and end the phase. */
  capture(phase: Phase, page: Page): Promise<void>
  /**
   * Watch the consent driver make its click. The last click the page receives from the driver
   * before GTM records the update is the choice, and it ends `before-consent`. A click that a
   * script makes counts only when there is no other.
   */
  watchChoice: WatchChoice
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
  const onClick = (trusted: boolean) => clicks.push({ at: Date.now(), trusted })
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
      return monitor ? monitor.live() : false
    },

    async capture(phase, page) {
      await bundle.snapshot(page, phase)
      wroteFile = true
      const file = await bundle.cookies(page.context(), page.url(), phase)
      cookies[phase] = JSON.parse(await readFile(join(dir, file), 'utf8')) as CookieSnapshot
      captured.push({ phase, at: Date.now() })
    },

    async watchChoice(wait) {
      const before = clicks.length
      try {
        await wait()
      } finally {
        waits.push(clicks.slice(before))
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
  /** Whether the monitor runs in the target's main frame now. */
  live(): Promise<boolean>
}

/**
 * Install the click monitor through a CDP session of one target: a binding that only the
 * monitor's world can call, and the script, for every new document and the current one.
 */
async function startMonitor(
  session: CDPSession,
  onClick: (trusted: boolean) => void,
): Promise<Monitor> {
  // The newest context of the monitor's world in each frame, to ask it whether it runs.
  const worlds = new Map<string, number>()
  session.on('Runtime.executionContextCreated', ({ context }) => {
    const frameId = (context.auxData as { frameId?: string } | undefined)?.frameId
    if (context.name === MONITOR_WORLD && frameId) worlds.set(frameId, context.id)
  })
  session.on('Runtime.bindingCalled', ({ name, payload }) => {
    if (name === BINDING && (payload === 'trusted' || payload === 'scripted')) {
      onClick(payload === 'trusted')
    }
  })
  // Without the Page domain enabled, the script would not run in documents loaded later.
  await session.send('Page.enable')
  await session.send('Runtime.enable')
  await session.send('Runtime.addBinding', { name: BINDING, executionContextName: MONITOR_WORLD })
  await session.send('Page.addScriptToEvaluateOnNewDocument', {
    source: clickMonitorScript(),
    worldName: MONITOR_WORLD,
    runImmediately: true,
  })
  return {
    async live() {
      try {
        const { frameTree } = await session.send('Page.getFrameTree')
        const contextId = worlds.get(frameTree.frame.id)
        if (contextId === undefined) return false
        const { result } = await session.send('Runtime.evaluate', {
          expression: `globalThis[${JSON.stringify(MARKER)}] === true && typeof globalThis[${JSON.stringify(BINDING)}] === 'function'`,
          contextId,
          returnByValue: true,
        })
        return result.value === true
      } catch {
        return false
      }
    },
  }
}
