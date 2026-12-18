# AGENTS.md

> Single source of truth for this package. `CLAUDE.md` points here. Keep this file current; it is
> read by every coding agent.

This package lives in the gtm workspace (`packages/consent-audit` of `anthnyalxndr/gtm_v2`),
beside gtm-preview, which it drives. The hooks, the verify gate, CI, the task issues and the
decision log are the workspace's, at the repository root. Paths here are relative to this
directory.

## Project

**consent-audit** produces consent evidence for a site that counsel can rely on. It runs one
gtm-preview session down one consent path and records what the site sent before the visitor
chose, after they chose, and at the end of the visit, with a screenshot, the cookie jar and a
video to back each phase.

The owner decided on 2026-12-17 that everything that names consent or evidence lives here, and
gtm-preview stays a neutral recorder. Do not add consent logic to gtm-preview. If this package
needs something gtm-preview cannot give through its hooks, record the gap in the task and add a
generic hook there in its own pull request.

This package was ported from gtm-preview pull requests 88, 89 and 90, which were reverted from
gtm-preview by pull request 95. The phase boundary and warning rules come from the four review
rounds on pull request 90; its comments are their spec.

## The command

```
consent-audit run <scenario.json> --path none|accept|decline|gpc [--driver <path>] --evidence <dir> [--out <report.json>] [--headed]
```

- The scenario is gtm-preview's scenario file. Its steps or flow driver run after the consent path.
- `--path none` clicks nothing and sends no signal. `--path gpc` sends Global Privacy Control:
  the `Sec-GPC: 1` header on every request of the context, and an init script that defines
  `navigator.globalPrivacyControl` as true on `Navigator.prototype` before any page script runs.
  `--path accept` and `--path decline` need `--driver`, a module that clicks the site's banner
  (`scenarios/flows/consent/README.md` explains how to write one). No other path takes one.
- `--evidence` is a new or empty directory. The command refuses a directory that holds anything.
- `--out` defaults to `<folder>.report.json` beside the evidence directory, and may not be inside
  it. The directory is resolved first, so `--evidence .` run in `site/ev` writes `site/ev.report.json`.
- Exit codes, which the step that summarises reports (#94) relies on:

  | Code | Meaning                                                                                 |
  | ---- | --------------------------------------------------------------------------------------- |
  | 0    | The run finished and the report is written.                                             |
  | 1    | The run ended early and the report is written. Its `failed` field says where.           |
  | 2    | No report was written: the command could not start, or the run failed before capturing. |

  Code 2 covers bad arguments, an unreadable scenario, a missing or unsafe code, an evidence
  directory that is not empty, a driver module that does not load, and a container rejected
  before the first capture.

## How a run uses gtm-preview

consent-audit imports `@anthnyalxndr/gtm-preview/lib` (`workspace:^`). That import resolves to
gtm-preview's `dist/`, so build gtm-preview after changing it; the root `pnpm verify` builds every
package in dependency order first. `runAudit` in `src/run.ts` calls `runSession` with these hooks:

| Hook             | What consent-audit does there                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `contextOptions` | `recordVideo` into the evidence directory, and `Sec-GPC: 1` on path gpc                                                     |
| `initScripts`    | The GPC script on path gpc                                                                                                  |
| `onContext`      | Sets up the click monitor in each page the context opens, names the context                                                 |
| `afterLoad`      | Settles, captures `before-consent`, checks the click monitor and runs the consent driver, settles, captures `after-consent` |
| `beforeClose`    | Captures `end`                                                                                                              |

The consent driver gets gtm-preview's driver context plus `waitForConsentUpdate(click, { timeoutMs })`
(`src/driver.ts`). It is built on `ctx.waitForRecord`: the click is the action, and the first
`CONSENT_STATE` record with command `update` captured after the click began ends the wait.

Every run that captured anything ends with a manifest and a report, so a bundle never stands
without the report that explains it. A run that ended early has `failed` set to the stage, and
its first warning is "The run ended early: <the redacted error>. The evidence covers only the
phases captured before that."

- A failed hook, such as a failed consent driver in `afterLoad`, makes `runSession` resolve with
  `failedHook` set. `failed` is the hook name and `session` is gtm-preview's report.
- A failed step, a failed flow driver or a rejected container makes `runSession` reject, and
  `beforeClose` does not run. `failed` is `step`, `driver` or `container`, or `run` for anything
  else. There is no `session`, and `hits` is empty.
- When nothing was captured, `runAudit` rejects and writes no report. It deletes the video so the
  directory is empty and the same command can run into it again.

## Phases and the click boundary

- `before-consent` is captured in `afterLoad` after `settleMs`, before the driver. `after-consent`
  is captured after the driver returns and the page settles, only when a driver ran. `end` is
  captured in `beforeClose`, after the steps or flow driver and `settleMs`.
- Every hit is labelled by its `at` against the phase windows. A window starts where the one
  before it ends, and a hit on a boundary belongs to the earlier phase. A hit after the `end`
  capture is `end`. A hit after the last window of a run that ended early has phase `null`.
- `before-consent` ends at the last trusted click (`isTrusted`) the page received while
  `waitForConsentUpdate` waited. A scripted click counts only when no trusted one was seen. When no
  click was seen, it ends when the driver returns. Without a driver it ends at its own capture.
- The monitor also reports each trusted `pointerdown` of the primary button (`button` 0), and
  marks a trusted click whose `detail` is 0 as one that no press made, as Enter or Space on a
  button makes. Some banners take the choice when the button is pressed and remove it, or rewrite
  their frame, so no click event ever fires. `choiceOf` matches presses to clicks in the order
  they came: a trusted pointer click is the click of the press still open before it, and a press
  with no such click after it is an act of its own, as is a key click. A press and its click are
  one act, timed at the click. The choice is the last trusted act of the wait. A wait that holds
  exactly one act, a click or a press, gives no warning, so a banner that acts on the press alone
  reads like any other. More than one act gives the "cannot tell" warning. Right and middle
  presses are not reported, since they choose nothing. The tests "sees a choice a banner takes on
  pointerdown, though no click follows", "takes a banner that acts on pointerdown alone for the
  choice, with no warning", "does not let a key press after a pointerdown choice pass for its
  click" and "does not count a press of another mouse button as a choice" pin this.
- A consent wait should hold only the choice click. A driver that needs to open a settings panel
  first makes that click before `waitForConsentUpdate`, as `scenarios/flows/consent/README.md`
  says.
- A wait that fails still counts the clicks the page received during it. A driver that clicks,
  times out waiting for the update and clicks again has made two clicks, and the report warns of
  both. PR 90 dropped the failed wait's clicks; this package keeps them because the click happened.
  The session-evidence test "counts the click of a wait that failed" pins it.
- Clicks are seen by a click monitor: a script that listens on `window` in the capture phase and
  reports `isTrusted` to Node. Hits and clicks are both timed by Node's clock on arrival, so they
  compare.
- The site under audit is not trusted. A page that could reach the monitor's reporting function
  could report a click that never happened, or stop the real one from being reported, and move the
  boundary without a warning. An init script in the page's own world cannot prevent that: PR 96's
  review showed that Playwright's `__playwright__binding__controller__`, which every main-world
  frame has, names every exposed binding and can be called or replaced by the page. So the monitor
  lives in an isolated world of its own (`MONITOR_WORLD` in `src/session-evidence.ts`). It shares
  the DOM, so it sees every click, but none of the page's JavaScript. It is set up through a CDP
  session per page: `Page.addScriptToEvaluateOnNewDocument` with a `worldName` and
  `runImmediately`, and `Runtime.addBinding` with `executionContextName`, so only that world can
  call the binding. `isTrusted` cannot be forged from any world. Do not move the monitor or its
  binding back into the main world, and do not use Playwright's `exposeBinding` for it. The tests
  "cannot be fooled by a page that forges a click or hides the real one" and "cannot be fooled
  through Playwright's binding controller either" pin this.
- Frames. CDP runs the monitor in every frame that shares the page's process, which includes a
  frame from another site in the default headless run. When Chromium isolates sites (a headed run
  does), such a frame moves to a process of its own when it navigates. The recorder then opens a
  CDP session for that frame and sets the monitor up there too, once per target. A click in such a
  frame between its navigation and that setup is not seen; the report then warns as for any
  missing click. Tests cover a same-origin frame and a cross-origin frame in both cases.
- What the page can still do to the monitor is checked, not prevented. `document.open()` erases
  every listener on the window, whichever world added it, and creates no new document, so the
  monitor's script does not run again although its globals survive. A monitor installed after the
  page's own scripts can lose a click to a window capture listener the page added first. So the
  monitor records whether it ran while the document was loading and before any script element
  (`early`), and `live()` requires that and dispatches a probe: an event of a type only the monitor
  knows, with a random name per target, sent from the monitor world to the same listener. The page
  sees no click and nothing is counted.
- The monitor also watches its document with a `MutationObserver`, which `document.open()` does
  not erase. When the document's children are removed, it probes in the same microtask, before
  another click can arrive. If the listener is gone, it puts it back, marks itself healed (which
  `live()` refuses), and reports the loss to Node. This runs in every frame that has a monitor,
  so a page cannot erase the monitor in a frame, or erase it and navigate to a fresh one before
  the wait ends, without the report knowing. A healed monitor still sees clicks, but a listener
  the page added in the same task as `document.open()` comes before it and could stop one.
- The monitor is set up when the context opens a page, while gtm-preview already navigates it,
  because gtm-preview has no hook between `newPage` and the first `goto`. Its CDP commands are
  sent together, and gtm-preview makes several calls of its own before navigating, so the setup
  wins in practice; a test that navigated at once still saw it win 20 times in 20. Before a
  consent driver runs, `afterLoad` asks `live()` about the main frame. If the monitor lost the
  race, was erased, or never started, the run ends with `failed` set to `run` and the warning "The
  run ended early: the tool's click monitor was not in place in the page from before the page's
  own scripts, … Repeat the run." Paths none and gpc click nothing that times a choice, so they
  skip the check. A gtm-preview hook awaited between `newPage` and `goto` would remove the race;
  none is needed for correctness, since a lost race ends the run.
- Every `live()` check is limited to `CDP_QUESTION_MS` (3 seconds), like the questions about a
  frame's listeners, since a paused or busy page may never answer. Before the consent driver the
  check is asked twice, as after a wait, so one long task of the page does not end the run. Two
  checks that both get no answer count as "monitor not in place": the run ends as above, and the
  report adds that the browser did not answer. After a wait, a check that gets no answer says the
  page was busy, not that it did anything to the monitor, so the report gives a warning of its own
  in place of the lost-monitor warning: "The page kept the browser too busy to answer for more
  than 3 seconds after the choice, …". A lost-monitor warning appears only when the monitor was
  found missing or a loss was reported. The tests "ends before the consent driver clicks, and says
  the browser did not answer", "asks again when the first check before the driver gets no answer"
  and "counts the monitor as lost when the browser never says after a wait whether it runs" pin
  this, with a CDP session that never answers (`test/silent-cdp.ts`).
- After each `waitForConsentUpdate`, the recorder asks `live()` about the main frame again, once
  more after the next document has started if the choice reloaded the page. If that fails, or any
  frame reported a loss before the wait ended, the report warns: "The page stopped the tool from
  seeing clicks while the consent choice was being made, …". A loss in the main frame, or in any
  frame whose document is not a child's initial about:blank, counts whenever it happened before
  the end of the wait. Without these checks, a driver that clicks twice in one wait with an erase
  between would show one ordinary click and no warning.
- Friendly iframes are the exception. Ad tags commonly add an iframe with no `src` and fill its
  initial about:blank with `document.open()`, `write` and `close` while the page loads. That
  erases the frame's monitor but says nothing about the choice, and a counsel-facing report must
  not say the page interfered when it did not. So the monitor records at install whether its
  document is a child frame's initial about:blank and reports such a loss apart (`lost-blank`),
  and Node tells clicks and losses apart by frame through the CDP execution context they came
  from. Such a loss gives the warning in two cases. First, a click of a consent wait landed in
  that frame, so a page that rewrote a banner frame is still caught. Second, the frame's window
  holds a capture click listener of the page when the loss is reported. Only a listener added
  before the monitor put its own back can run ahead of it and stop a click unseen, and a page that
  did that would leave the frame reporting no click at all, so Node asks CDP at once
  (`DOMDebugger.getEventListeners` on the window, from the frame's main-world context, which lists
  the page's listeners) and counts the loss when the answer is yes or the question fails. A
  capture `pointerdown` listener counts as well as a `click` one. Each wait awaits those answers
  before it decides, but no longer than `CDP_QUESTION_MS` (3 seconds) each, since a paused or busy
  frame may never answer. A question that times out gives its own warning, that the page kept the
  browser too busy to answer in a frame it had rewritten, not the lost-monitor warning. The test
  "does not hang when the browser never answers about a friendly iframe" pins this. The exception
  follows the document, not the frame. A frame keeps its id when it navigates, so clicks and
  losses are kept by the frame's id together with the id of the monitor world's context in that
  document, and a friendly frame that later loads a URL is treated like any frame loaded from a
  URL. The tests "does not blame the page for an ad that fills a friendly iframe while loading",
  "warns when a click of the wait lands in a friendly iframe the page rewrote", "treats a friendly
  iframe that later loads a real URL like any other frame" and "warns when the page puts a
  listener ahead of the monitor in a friendly iframe" pin the rule.
- Known limit: gtm-preview's own debug-record binding still goes through the main-world
  controller. A hostile page could push a fake `CONSENT_STATE` update and make
  `waitForConsentUpdate` resolve early, before the real update, so the consent driver and the
  `after-consent` capture could run at a moment the page chose. gtm-preview issue #97 tracks it.
- The report warns unless the waits held exactly one trusted act. The wording is PR 90's, in
  `src/phases.ts`, and the tests pin it. No click: "The tool saw no click while the consent choice
  was being made, …". With no press left without a click, more than one click or a scripted one
  gives "The tool saw N clicks … (n ordinary, m made by a script) and cannot tell for certain
  which click, if any, was the choice. …". With such a press, it counts acts: "The tool saw N
  presses or clicks … (n ordinary clicks, k presses of the pointer with no click after them, m
  clicks made by a script) and cannot tell for certain which, if any, was the choice. …"

## The evidence bundle

`src/evidence/` writes the bundle: a full-page PNG and a cookie snapshot per phase, the video, and
`manifest.json`. The manifest lists every file with its byte size and sha256, plus the Playwright
and Chromium versions and when the bundle was started. Cookie snapshots hold no values, and their
page URL has no query or fragment. Each cookie is first or third party by the page's registrable
domain, which Chromium decides from its Public Suffix List in a throwaway context that reaches no
host. A WebM whose declared length does not match its size within 30 seconds is listed under
`omitted` with a reason, not hashed, and the report warns about it. Nothing in the bundle is ever
overwritten.

## The report

One zod schema, `ConsentAuditReportSchema` in `src/types.ts`, exported from the package entry
(`src/lib.ts`) for the step that summarises reports. Every type is inferred from a schema there.

| Field                      | What it holds                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------- |
| `version`                  | 1                                                                                       |
| `site`                     | `{ startUrl, origin }`                                                                  |
| `scenario`                 | The scenario's name                                                                     |
| `container`, `environment` | The primary container's public id and environment number                                |
| `startedAt`, `finishedAt`  | ISO 8601 in local time with the offset, such as `-06:00`                                |
| `consent`                  | `{ path, driver?, gpc }`; `driver` only on accept and decline                           |
| `phases`                   | `[{ phase, until? }]`, `until` in epoch milliseconds, absent on end                     |
| `failed`                   | Only on a run that ended early: a hook name, `step`, `driver`, `container`, `run`       |
| `hits`                     | gtm-preview's hits, each with `phase`; empty when there is no `session`                 |
| `evidence`                 | `{ dir, manifest, files, omitted, cookies: { before-consent?, after-consent?, end? } }` |
| `warnings`                 | Plain-language notes for the reader of the evidence                                     |
| `session`                  | gtm-preview's `SessionReport`, as `buildReport` made it; absent when it rejected        |

`evidence.dir` is the bundle directory relative to the directory the report is in, with forward
slashes, so a report and its bundle can be moved together. #94 resolves it against the report's
own directory. `evidence.manifest` is `manifest.json` itself, `{ path, bytes, sha256 }`, hashed
after it was written, so the report pins the whole bundle.

## Secrets

- Codes come only from the environment variables the scenario names in `authCodeEnv`
  (`runnableFromEnv`). Fetching codes through the Tag Manager API is private to gtm-preview's CLI.
- No authorization code may reach the report, the evidence bundle, a log line or an error message.
  gtm-preview redacts only the primary container's code, so `runAudit` redacts the code of every
  container the scenario names from the report, from what it logs and from any error it throws
  (`src/redact.ts`). Redaction replaces the code as a string, so `runAudit` refuses, before it
  writes anything, a code shorter than 16 characters or with a character outside `[A-Za-z0-9_-]`.
  Real codes are 22 such characters; a test that needs a fake code uses one of that shape.
  Never record a HAR in this package; if one is ever needed, use
  `recordHar: { content: 'omit' }`, since the debug build holds the code.
- For the container tests, read the code of GTM-WNX8FFXW environment 2 from the owner-only cache
  `~/.config/gtm-preview/environment-codes.json` into `GTM_AUTH_WNX8FFXW` for the test process only.
  Never print it, log it, or write it into the repository or an evidence bundle.
- The fixture site in `test/fixtures/site` and the test container GTM-WNX8FFXW are the only targets
  for anything run from this repository. Never run a test or the command against a client site.

## Tests

| Kind                       | Where                                                                                              | Needs                            |
| -------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------- |
| Unit                       | `src/**/*.test.ts`                                                                                 | nothing                          |
| Bundle and recorder        | `test/evidence.integration.test.ts`, `test/session-evidence.integration.test.ts`                   | Chromium                         |
| Runs and the command       | `test/run-audit.integration.test.ts`                                                               | Chromium                         |
| A missing click monitor    | `test/run-audit.monitor.integration.test.ts`, `test/run-audit.monitor-timeout.integration.test.ts` | Chromium                         |
| Against the test container | `test/run-audit.container.integration.test.ts`                                                     | Chromium and `GTM_AUTH_WNX8FFXW` |

CI has no Chromium, so every browser test skips there and must be run locally
(`pnpm browsers` once). The fixture site is a copy of gtm-preview's pattern with this package's
own pages and a server that always takes a free port, whatever `PORT` the shell sets (only
`pnpm fixture` names one): the Cookiebot-shaped banner (`cookiebot.html`, and `?update-on-load` for a page that
pushes a consent update while loading) and the banner that slides in (`slow-banner.html`).

## Commands

Run these from this directory, or from the root with `pnpm --filter @anthnyalxndr/consent-audit`.

| Task                   | Command                                                     |
| ---------------------- | ----------------------------------------------------------- |
| Chromium (one time)    | `pnpm browsers`                                             |
| Run the command (dev)  | `pnpm dev run <scenario.json> --path none --evidence <dir>` |
| Build                  | `pnpm build`                                                |
| This package's checks  | `pnpm verify` (lint, typecheck, test)                       |
| One test file          | `pnpm vitest run src/phases.test.ts`                        |
| Serve the fixture site | `pnpm fixture`                                              |

## SDLC working agreements

The workspace's, as in gtm-preview's `AGENTS.md`: Conventional Commits with no attribution
trailer, a short-lived branch and a pull request for every change, tests with every change, never
`--no-verify` or a force push, and secrets out of the repository.
