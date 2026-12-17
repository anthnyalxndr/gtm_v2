import { describe, expect, it } from 'vitest'
import { REDACTED, redactCodes, redactValue, unsafeCodeReason } from './redact'

describe('redactCodes', () => {
  it('removes every code, raw and URL-encoded, from anywhere in the text', () => {
    const text = 'gtm_auth=abc+/=1&x=abc%2B%2F%3D1 second:def def'
    expect(redactCodes(text, ['abc+/=1', 'def'])).toBe(
      `gtm_auth=${REDACTED}&x=${REDACTED} second:${REDACTED} ${REDACTED}`,
    )
  })

  it('ignores an empty code', () => {
    expect(redactCodes('text', [''])).toBe('text')
  })
})

describe('redactValue', () => {
  it('redacts strings at any depth, keys included', () => {
    const value = { a: ['x-CODE-y'], CODE: { deep: 'CODE' }, n: 1 }
    expect(redactValue(value, ['CODE'])).toEqual({
      a: [`x-${REDACTED}-y`],
      [REDACTED]: { deep: REDACTED },
      n: 1,
    })
  })
})

describe('unsafeCodeReason', () => {
  it('accepts a code shaped like a real one', () => {
    expect(unsafeCodeReason('aB3_dE-fG7hIjK9lMnOpQr')).toBeUndefined()
    expect(unsafeCodeReason('a'.repeat(16))).toBeUndefined()
  })

  it.each([
    ['1', /1 characters long/],
    ['e', /at least 16/],
    ['a'.repeat(15), /15 characters long/],
    ['abcdefghijklmnop"', /other than letters/],
    ['abcdefghijklmnop/', /other than letters/],
    ['abcdefgh ijklmnop', /other than letters/],
  ])('refuses %j, which would corrupt the report', (code, reason) => {
    expect(unsafeCodeReason(code)).toMatch(reason)
  })

  it('names the danger: a short code rewrites the report it is redacted from', () => {
    expect(() => redactValue({ version: 1, until: 1734 }, ['1'])).toThrow()
    expect(redactValue({ version: 1 }, ['e'])).not.toHaveProperty('version')
  })
})
