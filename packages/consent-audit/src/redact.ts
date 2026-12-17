/**
 * Environment authorization codes unlock an unpublished container, so none may reach a report,
 * a log line or an evidence file. gtm-preview redacts only the primary container's code from
 * what it returns; this covers every container a scenario names.
 */
export const REDACTED = '<redacted>'

/** Replace every code, raw and URL-encoded, wherever it appears in `text`. */
export function redactCodes(text: string, codes: readonly string[]): string {
  let out = text
  for (const code of codes) {
    if (!code) continue
    for (const form of new Set([code, encodeURIComponent(code)]))
      out = out.split(form).join(REDACTED)
  }
  return out
}

/** A JSON value with every code redacted from every string in it, keys included. */
export function redactValue<T>(value: T, codes: readonly string[]): T {
  return JSON.parse(redactCodes(JSON.stringify(value), codes)) as T
}
