const pad = (n: number, width = 2) => String(Math.trunc(n)).padStart(width, '0')

/**
 * ISO 8601 in the machine's local time with its offset spelled out, such as
 * `2026-12-17T15:54:00.123-06:00`, so a reader sees both the wall-clock time of the run and the
 * zone it was in. UTC is written as `+00:00`.
 */
export function isoWithOffset(date: Date): string {
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${pad(date.getMilliseconds(), 3)}${sign}${pad(abs / 60)}:${pad(abs % 60)}`
  )
}
