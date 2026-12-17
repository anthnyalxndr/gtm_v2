import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright'
import { contextOptionsFor, startEvidence, type CookieSnapshot } from '../evidence'
import type { PhaseWindow } from '../report/parse-records'
import type { Phase, SessionEvidence } from '../report/types'

export interface SessionEvidenceRecorder {
  /** For `newContext`, so every page the session opens is recorded. */
  contextOptions: Pick<BrowserContextOptions, 'recordVideo'>
  /** Name the context the evidence comes from. Call it before the context opens a page. */
  attach(context: BrowserContext): void
  /** Screenshot the page, save the cookie jar, and end the phase. */
  capture(phase: Phase, page: Page): Promise<void>
  /** The consent driver is about to click the banner, which ends `before-consent`. */
  choiceMade(): void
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
  let choiceAt: number | undefined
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

    attach(opened) {
      context = opened
      opened.on('page', (page) => pages.push(page))
    },

    async capture(phase, page) {
      await bundle.snapshot(page, phase)
      captured = true
      const file = await bundle.cookies(page.context(), page.url(), phase)
      cookies[phase] = JSON.parse(await readFile(join(dir, file), 'utf8')) as CookieSnapshot
      capturedAt.push({ phase, at: Date.now() })
    },

    choiceMade() {
      choiceAt ??= Date.now()
    },

    async finish() {
      const { files, omitted } = await close()
      const warnings = omitted.map((v) => `evidence: video ${v.path} was left out: ${v.reason}`)
      if (cookies['after-consent'] && choiceAt === undefined) {
        warnings.push(
          'evidence: the consent driver did not click inside ctx.waitForConsentUpdate(), so the moment of the choice is unknown; before-consent ends where the driver started, and a hit that left before the click may be counted as after-consent',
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
