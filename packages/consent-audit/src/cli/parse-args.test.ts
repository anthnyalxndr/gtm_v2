import { describe, expect, it } from 'vitest'
import { parseArgs } from './parse-args'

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
