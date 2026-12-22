import type { Hit } from '@anthnyalxndr/gtm-preview/lib'
import { describe, expect, it } from 'vitest'
import {
  LIVE_TIMEOUT_WARNING,
  NO_CLICK_WARNING,
  checkBeforeDriver,
  choiceOf,
  choiceWarnings,
  labelHits,
  omittedWarnings,
  phaseAt,
  phaseWindows,
  type Click,
} from './phases'
import type { LiveAnswer } from './session-evidence'

const ordinary = (at: number): Click => ({ at, trusted: true })
const scripted = (at: number): Click => ({ at, trusted: false })
const press = (at: number): Click => ({ at, trusted: true, kind: 'pointerdown' })
/** A trusted click that no press made, as Enter or Space on a button makes. */
const key = (at: number): Click => ({ at, trusted: true, kind: 'key' })

describe('choiceOf', () => {
  it('takes the last ordinary click of a wait for the choice', () => {
    expect(choiceOf([[ordinary(10), ordinary(20)]])).toEqual({
      at: 20,
      ordinary: 2,
      scripted: 0,
      unclicked: 0,
    })
  })

  it('does not let a scripted click after the choice move the boundary', () => {
    expect(choiceOf([[ordinary(10), scripted(30)]]).at).toBe(10)
  })

  it('ignores a scripted click before the ordinary one too', () => {
    expect(choiceOf([[scripted(5), ordinary(10)]]).at).toBe(10)
  })

  it('takes a scripted click when the wait saw no ordinary one', () => {
    expect(choiceOf([[scripted(5), scripted(8)]])).toEqual({
      at: 8,
      ordinary: 0,
      scripted: 2,
      unclicked: 0,
    })
  })

  it('leaves the choice unknown when no click was seen', () => {
    expect(choiceOf([])).toEqual({
      at: undefined,
      ordinary: 0,
      scripted: 0,
      unclicked: 0,
    })
    expect(choiceOf([[], []]).at).toBeUndefined()
  })

  it('lets a later wait that saw a click replace an earlier one, and counts every click', () => {
    expect(choiceOf([[ordinary(10)], [], [scripted(40)]])).toEqual({
      at: 40,
      ordinary: 1,
      scripted: 1,
      unclicked: 0,
    })
    expect(choiceOf([[ordinary(10)], []]).at).toBe(10)
  })

  it('leaves the boundary at the click when each press was followed by one', () => {
    expect(choiceOf([[press(9), ordinary(10), press(19), ordinary(20)]])).toEqual({
      at: 20,
      ordinary: 2,
      scripted: 0,
      unclicked: 0,
    })
  })

  it('takes a press that no click followed for the choice, and counts it', () => {
    // A banner that takes the choice on pointerdown and removes its button fires no click.
    expect(choiceOf([[press(9), ordinary(10), press(50)]])).toEqual({
      at: 50,
      ordinary: 1,
      scripted: 0,
      unclicked: 1,
    })
  })

  it('takes a press over a scripted click', () => {
    expect(choiceOf([[scripted(5), press(9)]])).toEqual({
      at: 9,
      ordinary: 0,
      scripted: 1,
      unclicked: 1,
    })
  })

  it('matches a press to a click by order, so a key click does not take its place', () => {
    // The banner took the choice on the press; Enter on another button came a second later.
    expect(choiceOf([[press(0), key(1077)]])).toEqual({
      at: 1077,
      ordinary: 1,
      scripted: 0,
      unclicked: 1,
    })
    // A click before a press is not that press's click either.
    expect(choiceOf([[ordinary(0), press(500)]]).unclicked).toBe(1)
  })

  it('ignores a press when the clicks of the wait outnumber it', () => {
    expect(choiceOf([[ordinary(10), ordinary(20)]]).unclicked).toBe(0)
  })
})

describe('phaseWindows', () => {
  const captured = [
    { phase: 'before-consent' as const, at: 100 },
    { phase: 'after-consent' as const, at: 500 },
    { phase: 'end' as const, at: 900 },
  ]

  it('ends before-consent at the boundary and the others where they were captured', () => {
    expect(phaseWindows(captured, 300)).toEqual([
      { phase: 'before-consent', until: 300 },
      { phase: 'after-consent', until: 500 },
      { phase: 'end' },
    ])
  })

  it('ends before-consent where it was captured when no driver ran', () => {
    expect(phaseWindows([captured[0]!, captured[2]!])).toEqual([
      { phase: 'before-consent', until: 100 },
      { phase: 'end' },
    ])
  })

  it('keeps only what was captured when the run ended early', () => {
    expect(phaseWindows([captured[0]!], 300)).toEqual([{ phase: 'before-consent', until: 300 }])
    expect(phaseWindows([])).toEqual([])
  })
})

describe('phaseAt and labelHits', () => {
  const windows = phaseWindows(
    [
      { phase: 'before-consent', at: 100 },
      { phase: 'after-consent', at: 500 },
      { phase: 'end', at: 900 },
    ],
    300,
  )

  it('puts a moment on a boundary in the earlier phase', () => {
    expect(phaseAt(windows, 300)).toBe('before-consent')
    expect(phaseAt(windows, 301)).toBe('after-consent')
    expect(phaseAt(windows, 500)).toBe('after-consent')
    expect(phaseAt(windows, 501)).toBe('end')
  })

  it('counts a hit before the before-consent capture as before consent', () => {
    expect(phaseAt(windows, 0)).toBe('before-consent')
  })

  it('counts a hit after the end capture, while the page closes, as end', () => {
    expect(phaseAt(windows, 10_000)).toBe('end')
  })

  it('gives null after the last window of a run that ended early', () => {
    const early = phaseWindows([{ phase: 'before-consent', at: 100 }], 300)
    expect(phaseAt(early, 200)).toBe('before-consent')
    expect(phaseAt(early, 400)).toBeNull()
    expect(phaseAt([], 400)).toBeNull()
  })

  it('labels every hit by when it left and keeps the rest of it', () => {
    const hit = (at: number, eventName: string): Hit => ({
      at,
      vendor: 'ga4',
      host: 'www.google-analytics.com',
      path: '/g/collect',
      params: { en: eventName },
      eventName,
      outcome: 'aborted',
    })
    const labelled = labelHits(
      [hit(50, 'on_load'), hit(400, 'after_click'), hit(950, 'flow')],
      windows,
    )
    expect(labelled.map((h) => [h.eventName, h.phase])).toEqual([
      ['on_load', 'before-consent'],
      ['after_click', 'after-consent'],
      ['flow', 'end'],
    ])
    expect(labelled[0]).toEqual({ ...hit(50, 'on_load'), phase: 'before-consent' })
  })
})

describe('choiceWarnings', () => {
  const warn = (afterConsent: boolean, waits: Click[][], driverDone = true) =>
    choiceWarnings({ driverDone, afterConsent, choice: choiceOf(waits) })

  it('cannot tell which act was the choice when a press had no click after it', () => {
    expect(warn(true, [[press(0), ordinary(1), press(5)]])).toEqual([
      'evidence: The tool saw 2 presses or clicks while the consent choice was being made (1 ordinary click, 1 press of the pointer with no click after it, 0 clicks made by a script) and cannot tell for certain which, if any, was the choice. Hits sent around the time of the choice may be in the wrong phase, in either direction.',
    ])
  })

  it('says nothing when the one act of the wait was a press with no click', () => {
    expect(warn(true, [[press(5)]])).toEqual([])
  })

  it('says nothing when exactly one ordinary click was seen', () => {
    expect(warn(true, [[ordinary(1)]])).toEqual([])
    expect(warn(true, [[press(0), ordinary(1)]])).toEqual([])
  })

  it('says nothing when no consent driver ran', () => {
    expect(warn(false, [], false)).toEqual([])
  })

  it('says the choice time is unknown, in the wording PR 90 settled, when no click was seen', () => {
    expect(warn(true, [[]])).toEqual([NO_CLICK_WARNING])
    expect(NO_CLICK_WARNING).toBe(
      'evidence: The tool saw no click while the consent choice was being made, so it does not know when the choice was made. It counted every hit sent before the consent step finished as before consent, which may include hits sent after the choice.',
    )
  })

  it.each([
    [[[ordinary(1), ordinary(2)]], '2 clicks', '2 ordinary, 0 made by a script'],
    [[[ordinary(1), scripted(2)]], '2 clicks', '1 ordinary, 1 made by a script'],
    [[[scripted(1)]], '1 click', '0 ordinary, 1 made by a script'],
    [[[ordinary(1)], [ordinary(5)]], '2 clicks', '2 ordinary, 0 made by a script'],
  ])('warns unless one ordinary click was seen: %j', (waits, clicks, split) => {
    expect(warn(true, waits)).toEqual([
      `evidence: The tool saw ${clicks} while the consent choice was being made (${split}) and cannot tell for certain which click, if any, was the choice. Hits sent around the time of the choice may be in the wrong phase, in either direction.`,
    ])
  })

  it('names none of our functions', () => {
    const all = [...warn(true, [[]]), ...warn(true, [[ordinary(1), scripted(2)]])].join()
    expect(all).not.toMatch(/ctx\.|waitForConsentUpdate|driver\b/)
  })
})

describe('checkBeforeDriver', () => {
  /** A check that gives these answers in turn, and records how often it was asked. */
  const answers = (...given: LiveAnswer[]) => {
    const asked = { count: 0 }
    const ask = async () => given[asked.count++] ?? 'missing'
    return { ask, asked }
  }

  it('asks once when the monitor runs', async () => {
    const { ask, asked } = answers('live')
    expect(await checkBeforeDriver(ask)).toBe('live')
    expect(asked.count).toBe(1)
  })

  it('asks again when the first question gets no answer, and takes the second', async () => {
    expect(await checkBeforeDriver(answers('timed-out', 'live').ask)).toBe('live')
    expect(await checkBeforeDriver(answers('missing', 'live').ask)).toBe('live')
  })

  it('says the browser did not answer only when neither question got an answer', async () => {
    const { ask, asked } = answers('timed-out', 'timed-out')
    expect(await checkBeforeDriver(ask)).toBe('timed-out')
    expect(asked.count).toBe(2)
  })

  it('reports the monitor missing when the first check found it so and the second got no answer', async () => {
    // The browser answered the first question, so the time-out warning would overstate what
    // went unanswered.
    const { ask, asked } = answers('missing', 'timed-out')
    expect(await checkBeforeDriver(ask)).toBe('missing')
    expect(asked.count).toBe(2)
  })

  it('reports the monitor missing when the second check found it so', async () => {
    expect(await checkBeforeDriver(answers('timed-out', 'missing').ask)).toBe('missing')
    expect(await checkBeforeDriver(answers('missing', 'missing').ask)).toBe('missing')
  })

  it('says in its warning that both questions went unanswered', () => {
    expect(LIVE_TIMEOUT_WARNING).toBe(
      'evidence: The tool asked the browser twice whether its click monitor was running in the page, and the browser answered neither time within 3 seconds. The tool counted the monitor as not running, which is why the warning above appears.',
    )
  })
})

describe('omittedWarnings', () => {
  it('names each video left out and why', () => {
    expect(omittedWarnings([{ path: 'v.webm', reason: 'no file was written' }])).toEqual([
      'evidence: video v.webm was left out: no file was written',
    ])
  })
})
