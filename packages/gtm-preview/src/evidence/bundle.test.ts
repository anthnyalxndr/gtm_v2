import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { webm } from './fixtures/webm'
import { contextOptionsFor, startEvidence, type EvidenceManifest } from './index'

// These tests need no Chromium: only version() is read before a page or context is involved.
const browser = { version: () => '153.0.0.0' } as Browser

const readManifest = async (dir: string) =>
  JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as EvidenceManifest

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gtm-preview-evidence-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('startEvidence', () => {
  it('creates the bundle directory when it does not exist', async () => {
    const nested = join(dir, 'a', 'b')
    await startEvidence({ dir: nested, label: 'run', browser })
    expect(await readdir(nested)).toEqual([])
  })

  it('refuses a directory that already holds files, so two runs never share a manifest', async () => {
    await writeFile(join(dir, 'old.png'), 'old')
    await expect(startEvidence({ dir, label: 'run', browser })).rejects.toThrow(/not empty/)
  })
})

describe('finish', () => {
  it('lists every file in the bundle with its byte size and sha256', async () => {
    const evidence = await startEvidence({ dir, label: 'before consent', browser })
    await mkdir(join(dir, 'video'))
    const video = webm('abc')
    await writeFile(join(dir, 'video', 'b.webm'), video)
    await writeFile(join(dir, 'a.png'), '')
    const returned = await evidence.finish()

    const manifest = await readManifest(dir)
    expect(manifest).toEqual(returned)
    expect(manifest.files).toEqual([
      {
        path: 'a.png',
        bytes: 0,
        sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      },
      {
        path: 'video/b.webm',
        bytes: video.length,
        sha256: createHash('sha256').update(video).digest('hex'),
      },
    ])
    expect(manifest.omitted).toEqual([])
  })

  it('records the label, the versions and when the bundle was started', async () => {
    const before = Date.now()
    const evidence = await startEvidence({ dir, label: 'before consent', browser })
    const after = Date.now()
    await evidence.finish()

    const manifest = await readManifest(dir)
    const { version } = createRequire(import.meta.url)('playwright/package.json') as {
      version: string
    }
    expect(manifest.label).toBe('before consent')
    expect(manifest.playwrightVersion).toBe(version)
    expect(manifest.chromiumVersion).toBe('153.0.0.0')
    expect(new Date(manifest.createdAt).toISOString()).toBe(manifest.createdAt)
    expect(Date.parse(manifest.createdAt)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(manifest.createdAt)).toBeLessThanOrEqual(after)
  })

  it('closes the recorder: nothing can be added or finished again', async () => {
    const evidence = await startEvidence({ dir, label: 'run', browser })
    await evidence.finish()
    await expect(evidence.finish()).rejects.toThrow(/already finished/)
    await expect(evidence.snapshot({} as Page, 'late')).rejects.toThrow(/already finished/)
  })
})

describe('finish after a recording was cut off', () => {
  afterEach(() => vi.restoreAllMocks())

  /** A bundle holding one screenshot and expecting one video, whose wait times out at once. */
  async function bundleWithVideo(video: string) {
    const page = {
      context: () => context,
      screenshot: async () => Buffer.from('png'),
      video: () => ({ path: async () => join(dir, video) }),
    } as unknown as Page
    const context = { isClosed: () => true, pages: () => [page] }
    const evidence = await startEvidence({ dir, label: 'run', browser })
    const png = await evidence.snapshot(page, 'home')
    // Each look at the clock is a minute later.
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 60_000))
    return { evidence, png }
  }
  const paths = (manifest: EvidenceManifest) => manifest.files.map((f) => f.path)

  it('reports the video, then finishes without it once it has been deleted', async () => {
    const { evidence, png } = await bundleWithVideo('cut.webm')
    await writeFile(join(dir, 'cut.webm'), webm('frames', 'unknown'))
    await expect(evidence.finish()).rejects.toThrow(/cut\.webm is not complete/)
    await rm(join(dir, 'cut.webm'))

    const manifest = await evidence.finish()
    expect(paths(manifest)).toEqual([png])
    expect(manifest.omitted).toEqual([
      { path: 'cut.webm', reason: expect.stringMatching(/deleted/) as string },
    ])
    expect(await readManifest(dir)).toEqual(manifest)
  })

  it('says so when the file it expected never appeared', async () => {
    const { evidence, png } = await bundleWithVideo('never.webm')
    await expect(evidence.finish()).rejects.toThrow(/never\.webm is not complete/)

    const manifest = await evidence.finish()
    expect(paths(manifest)).toEqual([png])
    expect(manifest.omitted).toEqual([
      { path: 'never.webm', reason: expect.stringMatching(/no file/) as string },
    ])
  })

  it('can leave the video out at once, keeping the file and saying it is incomplete', async () => {
    const { evidence, png } = await bundleWithVideo('cut.webm')
    await writeFile(join(dir, 'cut.webm'), webm('frames', 'unknown'))

    const manifest = await evidence.finish({ omitIncomplete: true })
    expect(paths(manifest)).toEqual([png])
    expect(manifest.omitted).toEqual([
      { path: 'cut.webm', reason: expect.stringMatching(/incomplete/) as string },
    ])
    expect(await readdir(dir)).toContain('cut.webm')
  })

  it('remembers a video it only knew from the directory', async () => {
    const evidence = await startEvidence({ dir, label: 'run', browser })
    await writeFile(join(dir, 'popup.webm'), webm('frames', 'unknown'))
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 60_000))
    await expect(evidence.finish()).rejects.toThrow(/popup\.webm/)
    await rm(join(dir, 'popup.webm'))
    expect((await evidence.finish()).omitted.map((o) => o.path)).toEqual(['popup.webm'])
  })
})

describe('file labels', () => {
  it.each(['../escape', 'a/b', 'has space', ''])('rejects %j', async (label) => {
    const evidence = await startEvidence({ dir, label: 'run', browser })
    await expect(evidence.snapshot({} as Page, label)).rejects.toThrow(/label/)
    expect(await readdir(dir)).toEqual([])
  })
})

describe('contextOptionsFor', () => {
  it('records video into the bundle directory at the default viewport size', () => {
    expect(contextOptionsFor(dir)).toEqual({
      recordVideo: { dir, size: { width: 1280, height: 720 } },
    })
  })
})
