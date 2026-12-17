/**
 * The phase and click-boundary rules, as pure functions. They were settled over four review
 * rounds on gtm_v2 pull request 90, whose comments are the spec. Times are epoch milliseconds
 * on Node's clock, the clock gtm-preview times hits by.
 */
import type { AuditHit, OmittedVideo, Phase, PhaseWindow } from './types'
import type { Hit } from '@anthnyalxndr/gtm-preview/lib'

/** A click the page received, as the capture-phase listener reported it. */
export interface Click {
  at: number
  /** `isTrusted`: true for a click Playwright or a person made, false for a script's. */
  trusted: boolean
}

/** The consent choice as the clicks seen during the driver's waits place it. */
export interface Choice {
  /** When the choice was made, or undefined when no click was seen. */
  at: number | undefined
  ordinary: number
  scripted: number
}

/**
 * Where the clicks seen during each `waitForConsentUpdate` put the choice. Within one wait the
 * last trusted click is the choice, and a scripted click counts only when no trusted one was
 * seen: a page script's `element.click()` that follows the choice must not move the boundary
 * past hits the visitor consented to. A later wait that saw a click replaces an earlier one.
 */
export function choiceOf(waits: readonly (readonly Click[])[]): Choice {
  const choice: Choice = { at: undefined, ordinary: 0, scripted: 0 }
  for (const seen of waits) {
    const trusted = seen.filter((click) => click.trusted)
    choice.ordinary += trusted.length
    choice.scripted += seen.length - trusted.length
    choice.at = (trusted.at(-1) ?? seen.at(-1))?.at ?? choice.at
  }
  return choice
}

/**
 * The windows of the phases captured, in order. `before-consent` ends at `boundary` when there
 * is one (the choice, or the driver's return when no click was seen) and otherwise where it was
 * captured; `after-consent` ends where it was captured; `end` has no end.
 */
export function phaseWindows(
  captured: readonly { phase: Phase; at: number }[],
  boundary?: number,
): PhaseWindow[] {
  return captured.map(({ phase, at }) => {
    if (phase === 'end') return { phase }
    return { phase, until: phase === 'before-consent' ? (boundary ?? at) : at }
  })
}

/**
 * The phase a moment falls in. One on a boundary belongs to the earlier phase, so none moves out
 * of `before-consent`. Null after the last window when the run ended before `end`.
 */
export function phaseAt(windows: readonly PhaseWindow[], at: number): Phase | null {
  return windows.find((w) => w.until === undefined || at <= w.until)?.phase ?? null
}

/** Every hit with the phase it left in, by its `at`. */
export function labelHits(hits: readonly Hit[], windows: readonly PhaseWindow[]): AuditHit[] {
  return hits.map((hit) => ({ ...hit, phase: phaseAt(windows, hit.at) }))
}

/** A page erased the click monitor while the consent choice was being made. */
export const MONITOR_LOST_WARNING =
  'evidence: The page stopped the tool from seeing clicks while the consent choice was being made, for example by rewriting its document. A click may have gone unseen, so the moment the tool counts as the choice may be wrong. Repeat the run, or check the video for when the choice was made.'

export const NO_CLICK_WARNING =
  'evidence: The tool saw no click while the consent choice was being made, so it does not know when the choice was made. It counted every hit sent before the consent step finished as before consent, which may include hits sent after the choice.'

/**
 * The warnings a reader of the phases needs. None unless a consent driver ran, and none when
 * exactly one click was seen and it was an ordinary (trusted) one.
 */
export function choiceWarnings(opts: {
  /** The consent driver returned. */
  driverDone: boolean
  /** `after-consent` was captured. */
  afterConsent: boolean
  choice: Choice
}): string[] {
  const { driverDone, afterConsent, choice } = opts
  if (driverDone && choice.at === undefined) return [NO_CLICK_WARNING]
  if (!afterConsent) return []
  const { ordinary, scripted } = choice
  const total = ordinary + scripted
  if (total === 1 && ordinary === 1) return []
  return [
    `evidence: The tool saw ${total} click${total === 1 ? '' : 's'} while the consent choice was being made (${ordinary} ordinary, ${scripted} made by a script) and cannot tell for certain which click, if any, was the choice. Hits sent around the time of the choice may be in the wrong phase, in either direction.`,
  ]
}

/** One warning per recording the bundle had to leave out. */
export function omittedWarnings(omitted: readonly OmittedVideo[]): string[] {
  return omitted.map((v) => `evidence: video ${v.path} was left out: ${v.reason}`)
}
