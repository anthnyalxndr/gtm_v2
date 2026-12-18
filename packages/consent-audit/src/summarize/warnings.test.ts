import { describe, expect, it } from 'vitest'
import {
  BUSY_FRAME_WARNING,
  BUSY_WARNING,
  choiceWarnings,
  LIVE_TIMEOUT_WARNING,
  MONITOR_LOST_WARNING,
  NO_CLICK_WARNING,
  omittedWarnings,
} from '../phases'
import { phasesQualified, warningsFor } from './warnings'

const BOTH = ['before-consent', 'after-consent']

describe('phasesQualified', () => {
  it('puts every click-boundary warning on both sides of the choice', () => {
    for (const w of [NO_CLICK_WARNING, MONITOR_LOST_WARNING, BUSY_WARNING, BUSY_FRAME_WARNING]) {
      expect(phasesQualified(w)).toEqual(BOTH)
    }
  })

  it('recognises each "cannot tell" warning the run can write, whatever its counts', () => {
    const cases = [
      { ordinary: 2, scripted: 0, unclicked: 0 },
      { ordinary: 1, scripted: 1, unclicked: 0 },
      { ordinary: 0, scripted: 1, unclicked: 0 },
      { ordinary: 1, scripted: 0, unclicked: 1 },
      { ordinary: 0, scripted: 0, unclicked: 2 },
    ]
    for (const counts of cases) {
      const [warning] = choiceWarnings({
        driverDone: true,
        afterConsent: true,
        choice: { at: 1, ...counts },
      })
      expect(warning, JSON.stringify(counts)).toBeDefined()
      expect(phasesQualified(warning!)).toEqual(BOTH)
    }
  })

  it('puts a run that ended early, a missing recording and an unknown warning under every phase', () => {
    const ended =
      'The run ended early: boom. The evidence covers only the phases captured before that.'
    for (const w of [
      ended,
      LIVE_TIMEOUT_WARNING,
      ...omittedWarnings([{ path: 'v.webm', reason: 'r' }]),
      'something new',
    ]) {
      expect(phasesQualified(w)).toBe('every')
    }
  })
})

describe('warningsFor', () => {
  const warnings = ['general', NO_CLICK_WARNING]

  it('keeps the run order and leaves a click warning out of the end of the visit', () => {
    expect(warningsFor(warnings, 'before-consent')).toEqual(warnings)
    expect(warningsFor(warnings, 'after-consent')).toEqual(warnings)
    expect(warningsFor(warnings, 'end')).toEqual(['general'])
    expect(warningsFor(warnings, null)).toEqual(['general'])
  })
})
