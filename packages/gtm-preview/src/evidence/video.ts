import { open } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const SEGMENT_ID = Buffer.from([0x18, 0x53, 0x80, 0x67])

/** A recording that was still unfinished, or had no file at all, when the wait ran out. */
export class IncompleteVideoError extends Error {}

/**
 * Wait until a recorded video is complete. Closing the browser rather than the context, or a
 * crash, leaves ffmpeg writing after Playwright reports everything closed, and Playwright then
 * has no way to wait for it. So the file itself is asked: see `isComplete`.
 */
export async function waitForVideo(path: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await isComplete(path))) {
    if (Date.now() >= deadline) {
      throw new IncompleteVideoError(
        `video ${path} is not complete. Close the browser context and call finish() again, or delete the file if its recording was cut off`,
      )
    }
    await sleep(50)
  }
}

/**
 * A WebM is a short header and one segment holding everything else. ffmpeg leaves the
 * segment's length unknown while recording and fills it in at the end, so a complete file is
 * exactly as long as it declares.
 */
async function isComplete(path: string): Promise<boolean> {
  let file
  try {
    file = await open(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(1024), 0, 1024, 0)
    const id = buffer.indexOf(SEGMENT_ID)
    const start = id + SEGMENT_ID.length + 8
    if (id === -1 || start > bytesRead) return false
    // ffmpeg writes the length in 8 bytes, the first of which only says that there are 8.
    const length = buffer.readBigUInt64BE(id + SEGMENT_ID.length) & 0x00ff_ffff_ffff_ffffn
    return BigInt(start) + length === BigInt((await file.stat()).size)
  } finally {
    await file.close()
  }
}
