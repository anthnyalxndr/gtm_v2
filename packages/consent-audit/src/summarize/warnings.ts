/**
 * Which phases a run's warning qualifies, so the statement prints it under those phases' hit
 * counts. The warnings come from `src/phases.ts` and `src/run.ts` as plain strings; this matches
 * them against the same constants, so a reworded warning moves here with them.
 */
import { BUSY_FRAME_WARNING, BUSY_WARNING, MONITOR_LOST_WARNING, NO_CLICK_WARNING } from '../phases'
import type { Phase } from '../types'

const CLICK_BOUNDARY: readonly string[] = [
  NO_CLICK_WARNING,
  MONITOR_LOST_WARNING,
  BUSY_WARNING,
  BUSY_FRAME_WARNING,
]

/** The "cannot tell which click was the choice" warnings, whose counts vary. */
const UNCLEAR_CHOICE =
  /^evidence: The tool saw \d+ (click|clicks|press or click|presses or clicks) while the consent choice was being made/

/**
 * A warning about the moment of the choice can put a hit on the wrong side of it, so it qualifies
 * the phases on both sides. Any other warning (a run that ended early, a recording left out, or
 * one this module does not know) qualifies every phase.
 */
export function phasesQualified(warning: string): readonly Phase[] | 'every' {
  if (CLICK_BOUNDARY.includes(warning) || UNCLEAR_CHOICE.test(warning)) {
    return ['before-consent', 'after-consent']
  }
  return 'every'
}

/** The warnings to print under one phase's hit counts, in the run's order. */
export function warningsFor(warnings: readonly string[], phase: Phase | null): string[] {
  return warnings.filter((w) => {
    const phases = phasesQualified(w)
    return phases === 'every' || (phase !== null && phases.includes(phase))
  })
}
