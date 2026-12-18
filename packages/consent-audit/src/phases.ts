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
  /**
   * `pointerdown` for a trusted press of the pointer, reported because a banner can take the
   * choice on the press and remove its button, so that no click follows. Absent for a click.
   */
  kind?: 'pointerdown'
}

/** The consent choice as the clicks seen during the driver's waits place it. */
export interface Choice {
  /** When the choice was made, or undefined when no click was seen. */
  at: number | undefined
  ordinary: number
  scripted: number
  /** Trusted presses with no trusted click after them: in each wait, presses less clicks. */
  unclicked: number
}

/**
 * Where the clicks seen during each `waitForConsentUpdate` put the choice. Within one wait the
 * last trusted click or press is the choice, and a scripted click counts only when no trusted one
 * was seen: a page script's `element.click()` that follows the choice must not move the boundary
 * past hits the visitor consented to. A press normally comes just before its click, so it moves
 * the boundary only when no click followed it. A later wait that saw a click replaces an earlier
 * one.
 */
export function choiceOf(waits: readonly (readonly Click[])[]): Choice {
  const choice: Choice = { at: undefined, ordinary: 0, scripted: 0, unclicked: 0 }
  for (const seen of waits) {
    const clicks = seen.filter((c) => c.kind !== 'pointerdown')
    const presses = seen.filter((c) => c.kind === 'pointerdown' && c.trusted)
    const trusted = clicks.filter((click) => click.trusted)
    choice.ordinary += trusted.length
    choice.scripted += clicks.length - trusted.length
    choice.unclicked += Math.max(0, presses.length - trusted.length)
    const acts = seen.filter((c) => c.trusted)
    choice.at = (acts.at(-1) ?? clicks.at(-1))?.at ?? choice.at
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
  const { ordinary, scripted, unclicked } = choice
  const total = ordinary + scripted
  if (total === 1 && ordinary === 1 && unclicked === 0) return []
  const presses =
    unclicked === 0
      ? ''
      : `, ${unclicked} press${unclicked === 1 ? '' : 'es'} of the pointer with no click after ${unclicked === 1 ? 'it' : 'them'}`
  return [
    `evidence: The tool saw ${total} click${total === 1 ? '' : 's'} while the consent choice was being made (${ordinary} ordinary, ${scripted} made by a script${presses}) and cannot tell for certain which click, if any, was the choice. Hits sent around the time of the choice may be in the wrong phase, in either direction.`,
  ]
}

/**
 * Why a rewritten friendly iframe was counted as a loss without an answer: the browser did not
 * say in time whether the page had put a listener ahead of the tool's there.
 */
/** How long a CDP question about a frame's listeners may take before it is counted as a yes. */
export const CDP_QUESTION_MS = 3000

export const QUESTION_TIMEOUT_WARNING = `evidence: In a frame the page had rewritten, the browser did not say within ${CDP_QUESTION_MS / 1000} seconds whether the page had put a listener of its own ahead of the tool's. The tool counted that frame as one where clicks may have gone unseen, which is why the warning above appears.`

/**
 * Why the click monitor was counted as not running: the browser did not answer in time. It follows
 * the run-ended line before the consent driver, or the lost-monitor warning after a wait.
 */
export const LIVE_TIMEOUT_WARNING = `evidence: The browser did not say within ${CDP_QUESTION_MS / 1000} seconds whether the tool's click monitor was running in the page. The tool counted it as not running, which is why the warning above appears.`

/** One warning per recording the bundle had to leave out. */
export function omittedWarnings(omitted: readonly OmittedVideo[]): string[] {
  return omitted.map((v) => `evidence: video ${v.path} was left out: ${v.reason}`)
}
