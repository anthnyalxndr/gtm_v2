import { describe, expect, it } from 'vitest'
import { parseArgs, usage } from './parse-args'

const base = ['run', 's.json', '--evidence', 'ev']

describe('parseArgs', () => {
  it('parses a run on each path', () => {
    expect(parseArgs([...base, '--path', 'none'])).toEqual({
      kind: 'run',
      scenario: 's.json',
      path: 'none',
      evidence: 'ev',
      headed: false,
    })
    expect(parseArgs([...base, '--path', 'gpc', '--out', 'r.json', '--headed'])).toEqual({
      kind: 'run',
      scenario: 's.json',
      path: 'gpc',
      evidence: 'ev',
      out: 'r.json',
      headed: true,
    })
    expect(parseArgs([...base, '--path', 'accept', '--driver', 'a.mjs'])).toMatchObject({
      path: 'accept',
      driver: 'a.mjs',
    })
    expect(
      parseArgs(['run', '--path', 'decline', '--driver', 'd.mjs', '--evidence', 'e', 's.json']),
    ).toMatchObject({ scenario: 's.json', path: 'decline', driver: 'd.mjs' })
  })

  it('shows help with no command', () => {
    expect(parseArgs([])).toEqual({ kind: 'help' })
    expect(parseArgs(['--help'])).toEqual({ kind: 'help' })
  })

  it.each([
    [['audit'], /unknown command/],
    [[...base], /--path is required/],
    [['run', 's.json', '--path', 'none'], /--evidence is required/],
    [[...base, '--path', 'maybe'], /--path must be one of none, accept, decline, gpc/],
    [[...base, '--path', 'accept'], /accept needs --driver/],
    [[...base, '--path', 'decline'], /decline needs --driver/],
    [[...base, '--path', 'gpc', '--driver', 'a.mjs'], /gpc clicks no banner/],
    [[...base, '--path', 'none', '--driver', 'a.mjs'], /none clicks no banner/],
    [['run', '--path', 'none', '--evidence', 'e'], /exactly one scenario/],
    [[...base, 'other.json', '--path', 'none'], /exactly one scenario/],
    [[...base, '--path'], /--path needs a value/],
    [[...base, '--path', 'none', '--evidence', 'again'], /--evidence was given twice/],
    [[...base, '--path', 'none', '--pause'], /unknown option --pause/],
  ])('refuses %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(message)
  })
})

describe('parseArgs summarize', () => {
  it('takes one or more reports and an optional --out, in any order', () => {
    expect(parseArgs(['summarize', 'a.json'])).toEqual({ kind: 'summarize', reports: ['a.json'] })
    expect(parseArgs(['summarize', 'a.json', '--out', 's.md', 'b.json', 'c.json'])).toEqual({
      kind: 'summarize',
      reports: ['a.json', 'b.json', 'c.json'],
      out: 's.md',
    })
  })

  it.each([
    [['summarize'], /summarize needs at least one report file/],
    [['summarize', '--out', 's.md'], /summarize needs at least one report file/],
    [['summarize', 'a.json', '--out'], /--out needs a value/],
    [['summarize', 'a.json', '--out', '--headed'], /--out needs a value/],
    [['summarize', 'a.json', '--out', 'x.md', '--out', 'y.md'], /--out was given twice/],
    [['summarize', 'a.json', '--path', 'none'], /unknown option --path for summarize/],
    [['summarize', 'a.json', '--headed'], /unknown option --headed for summarize/],
  ])('refuses %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(message)
  })

  it('describes both commands in the usage', () => {
    expect(usage).toContain('consent-audit run <scenario.json>')
    expect(usage).toContain(
      'consent-audit summarize <report.json> [<report.json> ...] [--out <statement.md>]',
    )
  })
})
