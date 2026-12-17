import { describe, expect, it } from 'vitest'
import { REDACTED, redactCodes, redactValue } from './redact'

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
