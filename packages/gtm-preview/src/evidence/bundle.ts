import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, relative, resolve, sep } from 'node:path'
import type { Browser, BrowserContext, BrowserContextOptions, Cookie, Page } from 'playwright'
import { registrableDomain } from './registrable-domain'
import { IncompleteVideoError, waitForVideo } from './video'

const MANIFEST = 'manifest.json'

export interface EvidenceOptions {
  /** Where the bundle goes. Created if missing, and must be empty. */
  dir: string
  /** What the bundle is evidence of. Copied into the manifest. */
  label: string
  /** The browser the evidence comes from, for its version and its rules about domains. */
  browser: Browser
}

export interface CookieEvidence {
  name: string
  domain: string
  path: string
  /** ISO timestamp, or null for a cookie that lasts until the browser closes. */
  expires: string | null
  secure: boolean
  sameSite: Cookie['sameSite']
  party: 'first' | 'third'
}

export interface CookieSnapshot {
  capturedAt: string
  /** Without its query and fragment, which can carry cookie values (Google's `_gl` does). */
  pageUrl: string
  /** The domain that decides each cookie's party. */
  registrableDomain: string
  cookies: CookieEvidence[]
}

export interface EvidenceFile {
  /** Relative to the bundle directory, with forward slashes. */
  path: string
  bytes: number
  sha256: string
}

/** A recording that should be in the bundle and is not. */
export interface OmittedVideo {
  /** Relative to the bundle directory, as in `EvidenceFile`. */
  path: string
  reason: string
}

export interface EvidenceManifest {
  /** When the bundle was started, so no file in it is older. */
  createdAt: string
  label: string
  playwrightVersion: string
  chromiumVersion: string
  /** Every file in the bundle except the manifest itself and any file `omitted` names. */
  files: EvidenceFile[]
  /** Empty when every recording is in the bundle. */
  omitted: OmittedVideo[]
}

export interface EvidenceRecorder {
  /** Write a full-page PNG and return its file name. */
  snapshot(page: Page, label: string): Promise<string>
  /** Write the context's cookie jar, without values, and return its file name. */
  cookies(context: BrowserContext, pageUrl: string, label: string): Promise<string>
  /**
   * Wait for the videos to be complete, hash every file and write the manifest. The contexts
   * must be closed first, by closing them or the browser.
   *
   * A video that is not complete in time is an error. Delete the file and call this again to
   * finish without it, or pass `omitIncomplete` to finish without it at once and keep the file.
   * Either way the manifest names it under `omitted`.
   */
  finish(opts?: { omitIncomplete?: boolean }): Promise<EvidenceManifest>
}

/** `newContext` options that record a video of every page into the bundle directory. */
export function contextOptionsFor(dir: string): Pick<BrowserContextOptions, 'recordVideo'> {
  // Playwright shrinks video to fit 800x800 unless told otherwise; this is its default viewport.
  return { recordVideo: { dir, size: { width: 1280, height: 720 } } }
}

/** Start an evidence bundle in an empty directory. Call it before opening the context. */
export async function startEvidence({
  dir,
  label,
  browser,
}: EvidenceOptions): Promise<EvidenceRecorder> {
  await mkdir(dir, { recursive: true })
  if ((await readdir(dir)).length > 0) throw new Error(`evidence directory ${dir} is not empty`)
  const createdAt = new Date().toISOString()
  const contexts = new Set<BrowserContext>()
  const pages = new Set<Page>()
  // Absolute paths of every video the bundle should hold, kept from one finish() to the next.
  const expected = new Set<string>()
  const incomplete = new Map<string, 'cut off' | 'no file'>()
  let attempted = false
  let finished = false

  const assertOpen = () => {
    if (finished) throw new Error(`evidence bundle ${dir} is already finished`)
  }
  const track = (context: BrowserContext) => {
    contexts.add(context)
    for (const page of context.pages()) pages.add(page)
  }

  return {
    async snapshot(page, name) {
      assertOpen()
      assertFileLabel(name)
      track(page.context())
      const file = `${fileStamp(new Date())}-${name}.png`
      await writeNew(join(dir, file), await page.screenshot({ fullPage: true, type: 'png' }))
      return file
    },

    async cookies(context, pageUrl, name) {
      assertOpen()
      assertFileLabel(name)
      track(context)
      const now = new Date()
      const jar = await context.cookies()
      const url = new URL(pageUrl)
      const site = await registrableDomain(browser, url.hostname)
      const snapshot: CookieSnapshot = {
        capturedAt: now.toISOString(),
        pageUrl: url.origin + url.pathname,
        registrableDomain: site,
        cookies: jar.map((cookie) => describeCookie(cookie, site)),
      }
      const file = `${fileStamp(now)}-${name}.cookies.json`
      await writeNew(join(dir, file), toJson(snapshot))
      return file
    },

    async finish({ omitIncomplete = false } = {}) {
      assertOpen()
      if ([...contexts].some((context) => !context.isClosed())) {
        throw new Error('close the browser context before finish(): its video is still recording')
      }
      // Captured pages name their videos, which may not be on disk yet; the directory has the rest.
      for (const page of pages) {
        const path = await page.video()?.path()
        if (path) expected.add(resolve(path))
      }
      const present = await listVideos(dir)
      for (const path of present) expected.add(path)
      // A retry waits only for what is on disk, so a cut-off video can be deleted and left out.
      const results = await Promise.allSettled(
        (attempted ? present : [...expected]).map(async (path) => {
          try {
            await waitForVideo(path)
            incomplete.delete(path)
          } catch (err) {
            if (!(err instanceof IncompleteVideoError)) throw err
            incomplete.set(path, (await listVideos(dir)).includes(path) ? 'cut off' : 'no file')
            if (!omitIncomplete) throw err
          }
        }),
      )
      attempted = true
      for (const result of results) if (result.status === 'rejected') throw result.reason

      const onDisk = new Set(await listVideos(dir))
      const omitted = [...expected]
        .filter((path) => incomplete.has(path) || !onDisk.has(path))
        .map((path) => ({
          path: bundlePath(dir, path),
          reason: omissionReason(incomplete.get(path), onDisk.has(path)),
        }))
        .sort((a, b) => a.path.localeCompare(b.path))
      const manifest: EvidenceManifest = {
        createdAt,
        label,
        playwrightVersion: playwrightVersion(),
        chromiumVersion: browser.version(),
        files: await hashFiles(dir, new Set(omitted.map((video) => video.path))),
        omitted,
      }
      await writeNew(join(dir, MANIFEST), toJson(manifest))
      finished = true
      return manifest
    },
  }
}

function omissionReason(state: 'cut off' | 'no file' | undefined, onDisk: boolean): string {
  if (state === 'no file') return 'no file was written for this recording'
  if (!state) return 'the file was deleted before the manifest was written'
  return onDisk
    ? 'the recording was cut off, so the file in this directory is incomplete and was not hashed'
    : 'the recording was cut off and its incomplete file was deleted'
}

function describeCookie(cookie: Cookie, site: string): CookieEvidence {
  const host = cookie.domain.replace(/^\./, '')
  return {
    name: cookie.name,
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expires === -1 ? null : new Date(cookie.expires * 1000).toISOString(),
    secure: cookie.secure,
    sameSite: cookie.sameSite,
    party: host === site || host.endsWith(`.${site}`) ? 'first' : 'third',
  }
}

/** Every file under the directory, relative to it, with forward slashes. */
async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => bundlePath(dir, join(entry.parentPath, entry.name)))
    .sort()
}

function bundlePath(dir: string, path: string): string {
  return relative(dir, path).split(sep).join('/')
}

/** Absolute paths of the videos on disk. */
async function listVideos(dir: string): Promise<string[]> {
  return (await listFiles(dir))
    .filter((path) => path.endsWith('.webm'))
    .map((path) => resolve(dir, path))
}

async function hashFiles(dir: string, leaveOut: ReadonlySet<string>): Promise<EvidenceFile[]> {
  const paths = (await listFiles(dir)).filter((path) => !leaveOut.has(path))
  return Promise.all(
    paths.map(async (path) => {
      const body = await readFile(join(dir, path))
      return { path, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') }
    }),
  )
}

/** ISO 8601 basic format (20261216T194800.000Z): Windows does not allow colons in file names. */
function fileStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '')
}

function assertFileLabel(label: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(label)) {
    throw new Error(
      `evidence label ${JSON.stringify(label)} goes into a file name; use only letters, digits, "-" and "_"`,
    )
  }
}

/** Evidence is never overwritten: an existing file is an error. */
function writeNew(path: string, body: string | Buffer): Promise<void> {
  return writeFile(path, body, { flag: 'wx' })
}

function toJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

function playwrightVersion(): string {
  const pkg = createRequire(import.meta.url)('playwright/package.json') as { version: string }
  return pkg.version
}
