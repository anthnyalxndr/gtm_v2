import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  contextOptionsFor,
  startEvidence,
  type CookieSnapshot,
  type EvidenceRecorder,
} from '../src/evidence'
import { registrableDomain } from '../src/evidence/registrable-domain'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

// No secret is needed, so these run wherever `pnpm browsers` has been run. CI has no Chromium.
const enabled = existsSync(chromium.executablePath())
const STAMP = String.raw`\d{8}T\d{6}\.\d{3}Z`

describe.skipIf(!enabled)('evidence bundle (needs Chromium from `pnpm browsers`)', () => {
  let site: FixtureSite
  let browser: Browser
  beforeAll(async () => {
    site = await startFixtureSite()
    browser = await chromium.launch()
  }, 30_000)
  afterAll(async () => {
    await browser.close()
    await site.close()
  })

  let dir: string
  let evidence: EvidenceRecorder
  let context: BrowserContext
  let page: Page
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gtm-preview-evidence-'))
    evidence = await startEvidence({ dir, label: 'fixture', browser })
    context = await browser.newContext(contextOptionsFor(dir))
    // The fixture page asks for Google's hosts; nothing but the fixture server may be reached.
    await context.route(
      (url) => url.origin !== site.baseUrl,
      (route) => route.abort(),
    )
    page = await context.newPage()
    await page.goto(site.baseUrl + '/')
  })
  afterEach(async () => {
    await context.close()
    await rm(dir, { recursive: true, force: true })
  })

  const readCookies = async (path: string) =>
    JSON.parse(await readFile(join(dir, path), 'utf8')) as CookieSnapshot

  it('snapshot writes a PNG of the full page, named by time and label', async () => {
    await page.addStyleTag({ content: 'body { height: 3000px; margin: 0 }' })
    const file = await evidence.snapshot(page, 'before-consent')

    expect(file).toMatch(new RegExp(`^${STAMP}-before-consent\\.png$`))
    const png = await readFile(join(dir, file))
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG')
    // Width and height sit at fixed offsets in the PNG header.
    expect(png.readUInt32BE(16)).toBe(1280)
    expect(png.readUInt32BE(20)).toBeGreaterThanOrEqual(3000)
  })

  it('cookies writes the jar with each party and no values', async () => {
    const expires = Math.floor(Date.now() / 1000) + 3600
    await context.addCookies([
      { name: 'own', value: 'SECRET-1', url: site.baseUrl, sameSite: 'Lax' },
      {
        name: 'IDE',
        value: 'SECRET-2',
        domain: '.doubleclick.net',
        path: '/',
        expires,
        secure: true,
        sameSite: 'None',
      },
    ])
    const file = await evidence.cookies(context, `${site.baseUrl}/?_gl=SECRET-3#x`, 'after')

    expect(file).toMatch(new RegExp(`^${STAMP}-after\\.cookies\\.json$`))
    const snapshot = await readCookies(file)
    expect(snapshot.pageUrl).toBe(`${site.baseUrl}/`)
    expect(snapshot.cookies).toEqual([
      {
        name: 'own',
        domain: '127.0.0.1',
        path: '/',
        expires: null,
        secure: false,
        sameSite: 'Lax',
        party: 'first',
      },
      {
        name: 'IDE',
        domain: '.doubleclick.net',
        path: '/',
        expires: new Date(expires * 1000).toISOString(),
        secure: true,
        sameSite: 'None',
        party: 'third',
      },
    ])
    expect(await readFile(join(dir, file), 'utf8')).not.toContain('SECRET')
  })

  it('judges party by registrable domain, not by host or public suffix', async () => {
    const at = (name: string, domain: string) => ({ name, value: 'v', domain, path: '/' })
    await context.addCookies([
      at('parent', '.example.co.uk'),
      at('sibling', 'api.example.co.uk'),
      at('same-suffix', '.other.co.uk'),
      at('lookalike', '.notexample.co.uk'),
    ])
    const file = await evidence.cookies(context, 'https://www.example.co.uk/', 'uk')
    const { registrableDomain, cookies } = await readCookies(file)
    expect(registrableDomain).toBe('example.co.uk')
    expect(Object.fromEntries(cookies.map((c) => [c.name, c.party]))).toEqual({
      parent: 'first',
      sibling: 'first',
      'same-suffix': 'third',
      lookalike: 'third',
    })
  })

  it('leaves the recorded context and its jar alone while finding the registrable domain', async () => {
    await evidence.cookies(context, 'https://www.example.com/', 'one')
    expect(await context.cookies()).toEqual([])
    expect(context.pages()).toHaveLength(1)
    expect(browser.contexts()).toEqual([context])
  })

  it('refuses to finish while a captured context is open, because its video is incomplete', async () => {
    await evidence.snapshot(page, 'open')
    await expect(evidence.finish()).rejects.toThrow(/close the browser context/)
    await context.close()
    await expect(evidence.finish()).resolves.toBeDefined()
  })

  it('waits for the video when only the browser is closed', async () => {
    const own = await chromium.launch()
    const ownDir = await mkdtemp(join(tmpdir(), 'gtm-preview-evidence-'))
    try {
      const recorder = await startEvidence({ dir: ownDir, label: 'browser-only', browser: own })
      const ownContext = await own.newContext(contextOptionsFor(ownDir))
      const ownPage = await ownContext.newPage()
      await ownPage.setContent('<h1>recorded</h1>')
      await recorder.snapshot(ownPage, 'home')
      await own.close()

      const manifest = await recorder.finish()
      // Long enough for any late write by the encoder to show up as a changed file.
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const video = manifest.files.find((f) => f.path.endsWith('.webm'))
      const body = await readFile(join(ownDir, video!.path))
      expect(body.length).toBeGreaterThan(0)
      expect(video).toEqual({
        path: video!.path,
        bytes: body.length,
        sha256: createHash('sha256').update(body).digest('hex'),
      })
    } finally {
      await own.close()
      await rm(ownDir, { recursive: true, force: true })
    }
  })

  it('still finishes after a capture was attempted on a closed context', async () => {
    const png = await evidence.snapshot(page, 'home')
    await context.close()
    await expect(evidence.snapshot(page, 'late')).rejects.toThrow()
    await expect(evidence.cookies(context, site.baseUrl, 'late')).rejects.toThrow()

    const manifest = await evidence.finish()
    expect(manifest.files.map((f) => f.path)).toContain(png)
  })

  it('records a video that the manifest hashes with everything else', async () => {
    const png = await evidence.snapshot(page, 'home')
    const jar = await evidence.cookies(context, page.url(), 'home')
    await context.close()
    const webm = (await readdir(dir)).filter((f) => f.endsWith('.webm'))
    expect(webm).toHaveLength(1)

    const manifest = await evidence.finish()
    expect(manifest.chromiumVersion).toBe(browser.version())
    expect(manifest.files.map((f) => f.path).sort()).toEqual([png, jar, ...webm].sort())
    for (const file of manifest.files) {
      const body = await readFile(join(dir, file.path))
      expect(file.bytes).toBe(body.length)
      expect(file.bytes).toBeGreaterThan(0)
      expect(file.sha256).toBe(createHash('sha256').update(body).digest('hex'))
    }
  })

  it.each([
    ['www.example.com', 'example.com'],
    ['example.com', 'example.com'],
    ['a.b.example.co.uk', 'example.co.uk'],
    ['shop.someone.github.io', 'someone.github.io'],
    ['github.io', 'github.io'],
    ['localhost', 'localhost'],
    ['127.0.0.1', '127.0.0.1'],
    ['[::1]', '[::1]'],
  ])('registrableDomain(%s) is %s', async (host, expected) => {
    expect(await registrableDomain(browser, host)).toBe(expected)
  })
})
