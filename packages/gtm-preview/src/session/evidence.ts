import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright'
import { contextOptionsFor, startEvidence, type CookieSnapshot } from '../evidence'
import type { PhaseWindow } from '../report/parse-records'
import type { Phase, SessionEvidence } from '../report/types'
import type { WatchChoice } from './driver'

/** Binding the page calls for every click it receives. */
const CLICK_BINDING = '__gtmPreviewClick'

export interface SessionEvidenceRecorder {
  /** For `newContext`, so every page the session opens is recorded. */
  contextOptions: Pick<BrowserContextOptions, 'recordVideo'>
  /** Name the context the evidence comes from. Call it before the context opens a page. */
  attach(context: BrowserContext): Promise<void>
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
  /** Close the context and write the manifest. */
  finish(): Promise<{ evidence: SessionEvidence; phases: PhaseWindow[]; warnings: string[] }>
  /**
   * For a session that failed. Close the context and write the manifest for what was captured.
   * If nothing was, delete the video so the directory is empty again and a retry can use it.
   * Never throws, so the failure that led here stays the one reported.
   */
  abandon(log: (line: string) => void): Promise<void>
}

/** Start the evidence bundle of one session. Call it before opening the context. */
export async function startSessionEvidence(opts: {
  dir: string
  label: string
  browser: Browser
}): Promise<SessionEvidenceRecorder> {
  const { dir } = opts
  const bundle = await startEvidence(opts)
  const cookies: SessionEvidence['cookies'] = {}
  const capturedAt: { phase: Phase; at: number }[] = []
  const pages: Page[] = []
  let context: BrowserContext | undefined
  // When each click reached us. Hits are timed on arrival too, so the two are comparable.
  const clicks: { at: number; trusted: boolean }[] = []
  let choiceAt: number | undefined
  let choiceUnseen = false
  let choiceClicks = 0
  let captured = false

  const phases = (): PhaseWindow[] =>
    capturedAt.map(({ phase, at }) => {
      if (phase === 'end') return { phase }
      return { phase, until: phase === 'before-consent' ? (choiceAt ?? at) : at }
    })

  // A browser that crashed leaves a video that never completes. The process is about to end and
  // nobody could delete it and retry, so the manifest is written at once and names it as omitted.
  const close = async () => {
    await context?.close()
    return bundle.finish({ omitIncomplete: true })
  }

  return {
    contextOptions: contextOptionsFor(dir),

    async attach(opened) {
      context = opened
      opened.on('page', (page) => pages.push(page))
      await opened.exposeBinding(CLICK_BINDING, (_source, trusted: boolean) => {
        clicks.push({ at: Date.now(), trusted })
      })
      // Runs before any page script and in every frame. The capture phase on the window comes
      // first, so no handler of the page can act on a click or stop it before it is reported.
      await opened.addInitScript(
        `window.addEventListener('click', (e) => window[${JSON.stringify(CLICK_BINDING)}]?.(e.isTrusted), true)`,
      )
    },

    async capture(phase, page) {
      await bundle.snapshot(page, phase)
      captured = true
      const file = await bundle.cookies(page.context(), page.url(), phase)
      cookies[phase] = JSON.parse(await readFile(join(dir, file), 'utf8')) as CookieSnapshot
      capturedAt.push({ phase, at: Date.now() })
    },

    async watchChoice(wait) {
      const before = clicks.length
      await wait()
      const seen = clicks.slice(before)
      // Playwright's clicks are trusted. A page script's element.click() is not, and one that
      // follows the choice must not move the boundary past hits the visitor consented to.
      const trusted = seen.filter((click) => click.trusted)
      choiceClicks += trusted.length
      choiceAt = (trusted.at(-1) ?? seen.at(-1))?.at ?? choiceAt
    },

    consentDriverDone() {
      if (choiceAt !== undefined) return
      choiceUnseen = true
      choiceAt = Date.now()
    },

    async finish() {
      const { files, omitted } = await close()
      const warnings = omitted.map((v) => `evidence: video ${v.path} was left out: ${v.reason}`)
      if (choiceUnseen) {
        warnings.push(
          'evidence: no click was seen inside ctx.waitForConsentUpdate(), so the moment of the choice is unknown; before-consent ends where the consent driver ended, and a hit that left between the choice and that point is counted as before-consent',
        )
      }
      if (choiceClicks > 1) {
        warnings.push(
          `evidence: the consent driver made ${choiceClicks} clicks inside ctx.waitForConsentUpdate(); before-consent ends at the last of them, so if an earlier one was the choice, a hit that left in between is counted as before-consent`,
        )
      }
      return { evidence: { dir, files, omitted, cookies }, phases: phases(), warnings }
    },

    async abandon(log) {
      try {
        if (captured) {
          await close()
          log(`the evidence captured before the failure is in ${dir}`)
          return
        }
        await context?.close()
        const videos = await Promise.all(pages.map((page) => page.video()?.path()))
        await Promise.all(videos.map((path) => path && rm(path, { force: true })))
      } catch (err) {
        log(`the evidence in ${dir} is unfinished: ${err instanceof Error ? err.message : err}`)
      }
    },
  }
}
