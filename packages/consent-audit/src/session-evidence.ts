import { readFile, rm } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { BrowserContext, BrowserContextOptions, Page } from 'playwright'
import { contextOptionsFor, startEvidence } from './evidence'
import type { WatchChoice } from './driver'
import { choiceOf, choiceWarnings, omittedWarnings, phaseWindows, type Click } from './phases'
import type { CookieSnapshot, Evidence, EvidenceFile, Phase, PhaseWindow } from './types'

/**
 * The script that reports every click the page receives through the binding `name`. It runs
 * before any page script and in every frame. The capture phase on the window comes first, so no
 * handler of the page can act on a click or stop it before it is reported.
 *
 * The site under audit is not trusted: a page that could call the binding could report a click
 * that never happened, or replace it so the real click goes unreported, and move the boundary.
 * So the binding has a random name per run, and this script keeps it in a closure and deletes it
 * from `window` before any page script can see it. `isTrusted` itself cannot be forged.
 */
export function clickListenerScript(name: string): string {
  const key = JSON.stringify(name)
  return `(() => {
  const report = window[${key}];
  try { delete window[${key}]; } catch {}
  if (typeof report !== 'function') return;
  window.addEventListener('click', (e) => { report(e.isTrusted); }, true);
})()`
}

export interface SessionEvidenceRecorder {
  /** For `newContext`, so every page the session opens is recorded. */
  contextOptions: Pick<BrowserContextOptions, 'recordVideo'>
  /**
   * Name the context the evidence comes from and start listening for clicks. Call it before
   * the context opens a page: gtm-preview's `onContext` hook is that moment.
   */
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

  const recorder: SessionEvidenceRecorder = {
    contextOptions: contextOptionsFor(dir),

    async attach(opened) {
      context = opened
      bundle.attach(opened)
      opened.on('page', (page) => pages.push(page))
      const binding = `__consentAuditClick_${randomBytes(16).toString('hex')}`
      await opened.exposeBinding(binding, (_source, trusted: unknown) => {
        if (typeof trusted === 'boolean') clicks.push({ at: Date.now(), trusted })
      })
      await opened.addInitScript(clickListenerScript(binding))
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
