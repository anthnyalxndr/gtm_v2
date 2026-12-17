import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, relative, sep } from 'node:path'
import type { Browser, BrowserContext, BrowserContextOptions, Cookie, Page } from 'playwright'
import { registrableDomain } from './registrable-domain'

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

export interface EvidenceManifest {
  /** When the bundle was started, so no file in it is older. */
  createdAt: string
  label: string
  playwrightVersion: string
  chromiumVersion: string
  /** Every file in the bundle except the manifest itself. */
  files: EvidenceFile[]
}

export interface EvidenceRecorder {
  /** Write a full-page PNG and return its file name. */
  snapshot(page: Page, label: string): Promise<string>
  /** Write the context's cookie jar, without values, and return its file name. */
  cookies(context: BrowserContext, pageUrl: string, label: string): Promise<string>
  /** Hash every file and write the manifest. Close the context first, or its video is cut off. */
  finish(): Promise<EvidenceManifest>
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
  const openContexts = new Set<BrowserContext>()
  let finished = false

  const assertOpen = () => {
    if (finished) throw new Error(`evidence bundle ${dir} is already finished`)
  }
  const track = (context: BrowserContext) => {
    if (openContexts.has(context)) return
    openContexts.add(context)
    context.once('close', () => openContexts.delete(context))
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

    async finish() {
      assertOpen()
      if (openContexts.size > 0) {
        throw new Error('close the browser context before finish(): its video is still recording')
      }
      const manifest: EvidenceManifest = {
        createdAt,
        label,
        playwrightVersion: playwrightVersion(),
        chromiumVersion: browser.version(),
        files: await hashFiles(dir),
      }
      await writeNew(join(dir, MANIFEST), toJson(manifest))
      finished = true
      return manifest
    },
  }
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

async function hashFiles(dir: string): Promise<EvidenceFile[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort()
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
