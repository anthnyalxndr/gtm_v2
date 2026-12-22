/**
 * The phase and click-boundary rules, as pure functions. They were settled over four review
 * rounds on gtm_v2 pull request 90, whose comments are the spec. Times are epoch milliseconds
 * on Node's clock, the clock gtm-preview times hits by.
 */
import type { AuditHit, OmittedVideo, Phase, PhaseWindow } from './types'
import type { LiveAnswer } from './session-evidence'
import type { Hit } from '@anthnyalxndr/gtm-preview/lib'

/** A click the page received, as the capture-phase listener reported it. */
export interface Click {
  at: number
  /** `isTrusted`: true for a click Playwright or a person made, false for a script's. */
  trusted: boolean
  /**
   * `pointerdown` for a trusted press of the primary button, reported because a banner can take
   * the choice on the press and remove its button, so that no click follows. `key` for a trusted
   * click that no press made (its `detail` is 0), as Enter or Space on a button makes. Absent for
   * any other click.
   */
  kind?: 'pointerdown' | 'key'
}

/** The consent choice as the clicks seen during the driver's waits place it. */
export interface Choice {
  /** When the choice was made, or undefined when no click was seen. */
  at: number | undefined
  ordinary: number
  scripted: number
  /** Trusted presses that no trusted pointer click followed in the same wait. */
  unclicked: number
}

/**
 * Where the clicks seen during each `waitForConsentUpdate` put the choice. Within one wait the
 * last trusted click or press is the choice, and a scripted click counts only when no trusted one
 * was seen: a page script's `element.click()` that follows the choice must not move the boundary
 * past hits the visitor consented to. A later wait that saw a click replaces an earlier one.
 *
 * Presses are matched to clicks in the order they came. A trusted pointer click is the click of
 * the press still open before it; a press that no such click followed is a choice of its own (a
 * banner that acts on the press and removes its button), and so is a key click, which no press
 * made. A press and its click are one act, timed at the click.
 */
export function choiceOf(waits: readonly (readonly Click[])[]): Choice {
  const choice: Choice = { at: undefined, ordinary: 0, scripted: 0, unclicked: 0 }
  for (const seen of waits) {
    let open = 0
    let lastAct: number | undefined
    let lastScripted: number | undefined
    for (const event of seen) {
      if (!event.trusted) {
        if (event.kind !== 'pointerdown') {
          choice.scripted++
          lastScripted = event.at
        }
        continue
      }
      lastAct = event.at
      if (event.kind === 'pointerdown') open++
      else {
        choice.ordinary++
        if (event.kind !== 'key' && open > 0) open--
      }
    }
    choice.unclicked += open
    choice.at = lastAct ?? lastScripted ?? choice.at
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
 * The warnings a reader of the phases needs. None unless a consent driver ran, and none when the
 * waits held exactly one trusted act: an ordinary click, or a press that no click followed.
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
  const after =
    'Hits sent around the time of the choice may be in the wrong phase, in either direction.'
  if (unclicked === 0) {
    const total = ordinary + scripted
    if (total === 1 && ordinary === 1) return []
    return [
      `evidence: The tool saw ${total} click${total === 1 ? '' : 's'} while the consent choice was being made (${ordinary} ordinary, ${scripted} made by a script) and cannot tell for certain which click, if any, was the choice. ${after}`,
    ]
  }
  const acts = ordinary + unclicked + scripted
  if (acts === 1) return []
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const parts = [
    plural(ordinary, 'ordinary click', 'ordinary clicks'),
    plural(
      unclicked,
      'press of the pointer with no click after it',
      'presses of the pointer with no click after them',
    ),
    plural(scripted, 'click made by a script', 'clicks made by a script'),
  ]
  return [
    `evidence: The tool saw ${plural(acts, 'press or click', 'presses or clicks')} while the consent choice was being made (${parts.join(', ')}) and cannot tell for certain which, if any, was the choice. ${after}`,
  ]
}

/** How long one CDP question about the click monitor may take before it counts as unanswered. */
export const CDP_QUESTION_MS = 3000

/**
 * The check before the consent driver: whether the click monitor runs in the page. It is asked
 * twice, as after a wait, so that one long task of the page does not end the run. `timed-out`
 * only when neither question got an answer in time. `missing` from either question means the
 * browser said the monitor was not running, or the recorder knew no monitor context in the main
 * frame and so asked nothing, or a CDP command failed. None of those is a time-out, so the
 * time-out warning would overstate what went unanswered, and the run reports the monitor as not
 * in place without it.
 */
export async function checkBeforeDriver(ask: () => Promise<LiveAnswer>): Promise<LiveAnswer> {
  const first = await ask()
  if (first === 'live') return 'live'
  const second = await ask()
  if (second === 'live') return 'live'
  return first === 'timed-out' && second === 'timed-out' ? 'timed-out' : 'missing'
}

/**
 * Why the check before the consent driver counted the click monitor as not in place: neither of
 * its two questions got an answer. It follows the run-ended line.
 */
export const LIVE_TIMEOUT_WARNING = `evidence: The tool asked the browser twice whether its click monitor was running in the page, and the browser answered neither time within ${CDP_QUESTION_MS / 1000} seconds. The tool counted the monitor as not running, which is why the warning above appears.`

/**
 * After a wait, the check of the click monitor got no answer. The page did nothing the tool saw
 * against the monitor, so this is said in place of the lost-monitor warning, not as an addition.
 */
export const BUSY_WARNING = `evidence: The page kept the browser too busy to answer for more than ${CDP_QUESTION_MS / 1000} seconds after the choice, so the tool could not confirm its click monitor was still running. A click may have gone unseen. Check the video for when the choice was made.`

/**
 * A friendly iframe was rewritten and the question whether the page put a listener ahead of the
 * monitor there got no answer.
 */
export const BUSY_FRAME_WARNING = `evidence: The page kept the browser too busy to answer for more than ${CDP_QUESTION_MS / 1000} seconds in a frame it had rewritten, so the tool could not confirm that no listener of the page ran ahead of its click monitor there. A click may have gone unseen. Check the video for when the choice was made.`

/** One warning per recording the bundle had to leave out. */
export function omittedWarnings(omitted: readonly OmittedVideo[]): string[] {
  return omitted.map((v) => `evidence: video ${v.path} was left out: ${v.reason}`)
}
