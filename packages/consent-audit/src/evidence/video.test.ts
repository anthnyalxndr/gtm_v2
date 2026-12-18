import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { waitForVideo } from './video'
import { webm } from './fixtures/webm'

let dir: string
let path: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'consent-audit-video-'))
  path = join(dir, 'v.webm')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('waitForVideo', () => {
  it('returns for a video exactly as long as it declares', async () => {
    await writeFile(path, webm('frames'))
    await expect(waitForVideo(path, 0)).resolves.toBeUndefined()
  })

  it.each([
    ['is missing', undefined],
    ['is empty', Buffer.alloc(0)],
    ['is still recording, with its length unknown', webm('frames', 'unknown')],
    ['was cut short', webm('frames').subarray(0, -1)],
  ])('gives up, naming the file, when the video %s', async (_why, body) => {
    if (body) await writeFile(path, body)
    await expect(waitForVideo(path, 0)).rejects.toThrow(/v\.webm/)
  })

  it('waits for a video that is completed while it watches', async () => {
    await writeFile(path, '')
    setTimeout(() => void writeFile(path, webm('frames')), 100)
    await expect(waitForVideo(path, 5000)).resolves.toBeUndefined()
  })
})
