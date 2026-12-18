import { afterEach, describe, expect, it, vi } from 'vitest'
import { isoWithOffset } from './time'

describe('isoWithOffset', () => {
  afterEach(() => vi.unstubAllEnvs())
  const instant = new Date('2026-12-17T21:54:03.045Z')

  it('writes local time with the offset spelled out, naming the same instant', () => {
    const text = isoWithOffset(instant)
    expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/)
    expect(Date.parse(text)).toBe(instant.getTime())
  })

  it('handles an offset behind UTC, ahead of it, by half hours, and UTC itself', () => {
    const at = (offsetMinutes: number) => {
      const date = new Date(instant)
      vi.spyOn(date, 'getTimezoneOffset').mockReturnValue(-offsetMinutes)
      const local = new Date(instant.getTime() + offsetMinutes * 60_000)
      for (const [name, value] of [
        ['getFullYear', local.getUTCFullYear()],
        ['getMonth', local.getUTCMonth()],
        ['getDate', local.getUTCDate()],
        ['getHours', local.getUTCHours()],
        ['getMinutes', local.getUTCMinutes()],
        ['getSeconds', local.getUTCSeconds()],
        ['getMilliseconds', local.getUTCMilliseconds()],
      ] as const) {
        vi.spyOn(date, name).mockReturnValue(value)
      }
      return isoWithOffset(date)
    }
    expect(at(-360)).toBe('2026-12-17T15:54:03.045-06:00')
    expect(at(330)).toBe('2026-12-18T03:24:03.045+05:30')
    expect(at(0)).toBe('2026-12-17T21:54:03.045+00:00')
    for (const offset of [-360, 330, 0]) expect(Date.parse(at(offset))).toBe(instant.getTime())
  })
})
