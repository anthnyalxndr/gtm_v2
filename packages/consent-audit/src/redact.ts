/**
 * Environment authorization codes unlock an unpublished container, so none may reach a report,
 * a log line or an evidence file. gtm-preview redacts only the primary container's code from
 * what it returns; this covers every container a scenario names.
 */
export const REDACTED = '<redacted>'

/** Shortest code redaction accepts. Real codes are 22 characters. */
export const MIN_CODE_LENGTH = 16

/**
 * Why a code cannot be redacted safely, or undefined when it can. Redaction replaces text inside
 * JSON, so a short code, or one with characters JSON or a URL treat specially, would rewrite keys,
 * numbers or quotes instead of only itself, and break the report.
 */
export function unsafeCodeReason(code: string): string | undefined {
  if (code.length < MIN_CODE_LENGTH) {
    return `it is ${code.length} characters long, and redaction needs at least ${MIN_CODE_LENGTH}`
  }
  if (!/^[A-Za-z0-9_-]+$/.test(code)) {
    return 'it has characters other than letters, digits, "-" and "_"'
  }
  return undefined
}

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
