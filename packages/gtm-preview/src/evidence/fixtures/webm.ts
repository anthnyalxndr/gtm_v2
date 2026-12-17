/** The smallest file with a WebM's outer structure, as ffmpeg leaves it before or after the end. */
export function webm(content: string, length: 'declared' | 'unknown' = 'declared'): Buffer {
  const header = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80])
  const segment = Buffer.from([
    0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  ])
  if (length === 'declared') segment.writeUIntBE(Buffer.byteLength(content), 6, 6)
  if (length === 'declared') segment[5] = 0
  return Buffer.concat([header, segment, Buffer.from(content)])
}
