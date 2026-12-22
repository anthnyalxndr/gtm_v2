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
- Exit codes:

  | Code | Meaning                                                                                 |
  | ---- | --------------------------------------------------------------------------------------- |
  | 0    | The run finished and the report is written.                                             |
  | 1    | The run ended early and the report is written. Its `failed` field says where.           |
  | 2    | No report was written: the command could not start, or the run failed before capturing. |

  Code 2 covers bad arguments, an unreadable scenario, a missing or unsafe code, an evidence
  directory that is not empty, a driver module that does not load, and a container rejected
  before the first capture.

## Summarizing reports for counsel

```
consent-audit summarize <report.json> [<report.json> ...] [--out <statement.md>]
```

`summarize` renders run reports as one markdown statement for counsel. It is a pure renderer over
report JSON and never opens a browser. Without `--out` it prints the statement. It exits 0 when
the statement is written and 2 when an argument or a report was refused.

- Each report is validated with `ConsentAuditReportSchema` (`src/summarize/load.ts`). A bare
  gtm-preview `SessionReport` is refused with a message that says to run the scenario through
  `consent-audit run`. Two reports on one consent path are refused with a message naming both
  files, and so are reports of different site origins, containers or environments, since the
  header names one of each. `--out` may not name one of the reports or lie inside a report's
  evidence folder. Both are compared as the disk names them (`canonicalPath`: links followed, and
  the stored case on a case-insensitive disk, so `A.json` is caught as `a.json`).
- `evidence.dir` is resolved against the directory of the report it came from. The statement names
  that folder, and each report, relative to the statement's own folder, or to the working
  directory when the statement is printed, so the statement, reports and bundles move together.
- The statement opens with the site, the period covered (earliest `startedAt` to latest
  `finishedAt`, verbatim, so ISO 8601 with the offset), the container and environment, a short
  guide for the reader, and the policy in plain sentences generated from the policy module. Then
  one section per report in the order none, accept, decline, gpc.
- A section starts with a note when the run ended early (`failed`), then a one-line verdict, then
  the facts of the visit. Then one block per phase (before consent, after the choice, end of the
  visit), and a block for hits after a run ended early when there are any. Each block has the hit
  count, the warnings that qualify it, a table of the hits (vendor, host and path, outcome, the
  gcs parameter verbatim, and the policy's verdict on the hit), the cookies of that phase's
  snapshot grouped by party, and the consent states GTM recorded at its events in the phase. A
  phase that was not captured says why. Then GTM's tag decisions per phase for the primary
  container, its mismatches, any unattributed hits and the session's own notes. Then the
  evidence: the bundle folder, the manifest with its size and SHA-256, every file with size and
  SHA-256, and each omitted recording with its reason. A report with no files, no omitted
  recording and no cookie snapshot says that no bundle was captured.
- Warnings are printed verbatim, as `> Warning: ...` lines directly under the hit count of every
  phase they qualify (`src/summarize/warnings.ts`). A warning about the moment of the choice
  (no click, several clicks or presses, a lost click monitor, a page too busy to answer) qualifies
  before consent and after the choice, because it can put a hit on the wrong side of the choice.
  Any other warning, including one this package does not know yet, qualifies every phase. The
  matching uses the constants in `src/phases.ts`, so reword a warning there and the test in
  `warnings.test.ts` will say whether it is still placed. The verdict line says "qualified by N
  warnings below" whenever the run has a warning.
- The site under audit sets much of what a report holds: page addresses, event and cookie names,
  error messages. So every such value goes through `text` (markdown and HTML escaped) or `code` (a
  fence longer than any backtick run in the value) in `render.ts`, and through `cell` in a table.
  All three flatten every line ending through `flatten`: CR LF, a bare CR (GitHub ends a line
  there), LF, U+2028, U+2029 and U+0085. `text` also drops leading spaces and escapes a leading
  `#`, `+`, `-`, `=` or `1.`, since a session error starts a list item and could open a heading in
  it. So a hostile page cannot forge a heading, row, link, tag
  or verdict in the statement. The tests "lets nothing the site controls add markdown or HTML to
  the statement" and "lets no site text break a line with … to forge a heading" pin this.
- Escaping cannot stop GitHub from turning a bare URL in site text into a link. That adds a
  clickable address, never a heading or a verdict.
- Tag Manager events after a run ended early get their own block, with their consent states,
  whenever there are any, even with no hits there.
- GTM events are placed in phases by their own `at`, which the page's clock took. Hits are timed
  by Node's clock; on one machine the two agree to within milliseconds.

### The policy module

`src/summarize/policy.ts` holds every judgement the statement makes, and nothing else does:

- `VENDORS`, keyed by gtm-preview's vendor id, gives each vendor a label and says whether it may
  send cookieless pings. Seeded from the DeepScribe engagement's `TRACKERS` map: Google Analytics 4
  and Google Ads may; Microsoft Advertising, Meta, LinkedIn, TikTok and Pinterest must send
  nothing. Floodlight is held to the stricter rule until the owner decides. A vendor missing from
  the table must send nothing.
- A cookieless ping is a hit from a cookieless vendor whose gcs is exactly `G100`.
- A tracking cookie is any third-party cookie, or a first-party cookie whose name matches the
  short list of tracker names (`_ga`, `_gac_*`, `_dc_gtm_*`, `FPID`, `_gcl_*`, `_fbp`, `_uetvid`,
  `_tt_enable_cookie`, `hubspotutk` and so on).
- `ruleFor(path, phase, afterChoiceCaptured)`: before consent is restricted on every path. After
  an accept, the rest of the visit is open, but only when the run captured the after-the-choice
  phase. An accept run that ended before it (no consent update in time) does not show the
  acceptance took effect, so its later hits are judged as restricted and named. After a decline, with Global Privacy Control, or with no choice, the whole
  visit stays restricted. Hits after a run ended early follow the end-of-visit rule. A restricted
  phase allows only cookieless pings and no tracking cookies; an open phase allows anything.
- `judgeReport` gives pass, does not pass, or incomplete, the before-consent counts the verdict
  line calls out, each problem in plain words, and `unchecked`, the restricted phases the run
  captured without a cookie snapshot. Incomplete means nothing captured breaks the policy, but the
  run ended early or a restricted phase's cookies were never looked at. A missing snapshot never
  counts as "no tracking cookies"; the verdict line says no snapshot was taken. `describePolicy` writes the policy into the statement.

Change the policy only there, and change `policy.test.ts` with it.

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
- A click on a label makes the browser click the label's control as well, in the same task: a
  checkbox the label wraps, or the control its `for` names. The page then receives two trusted
  clicks with detail 1 for one act of the visitor. The monitor reports the label's click and not
  the copy. It knows the copy by its target, the control that `label.control` names (the label is
  found from `composedPath()[0]`, so open shadow roots count), and by the same trust, detail,
  screen position and time stamp as the label's click, which the browser copies and no later
  click can share. It forgets the label's click when the task ends. So one click on such a label
  gives no warning, and a later real click on the control, or a second click on the label, still
  counts as a second act. A script's `label.click()` likewise counts as one scripted click. Two
  cases make the copy count as well, so the report warns of two clicks: in a closed shadow root
  the monitor cannot see the label, and a page that changes the label's `for` or its control
  during the click sends the copy to a control other than the one the monitor noted. Both
  over-count and hide nothing.
  The tests "counts one click on … as one act, with no warning", "still counts a second, real
  click after one on …" and "counts two clicks on the same label as two acts" pin this, on the
  fixture page `labels.html`.
- The monitor reads no DOM method or property through an element of the page. Named inputs of a
  form replace the form's own (`<input name="closest">` makes `form.closest` that input) in every
  world, the monitor's too. So it calls `Element.prototype.closest`, `Node.prototype.contains` and
  the `HTMLLabelElement.prototype.control` getter directly, and a lookup that still throws counts
  as no label, so the click is reported. The test "still reports a click on a form whose inputs
  replace its DOM methods" pins this.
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
  check is asked twice, as after a wait, so one long task of the page does not end the run
  (`checkBeforeDriver` in `src/phases.ts`). Two checks that both get no answer count as "monitor
  not in place": the run ends as above, and the report adds "The tool asked the browser twice
  whether its click monitor was running in the page, and the browser answered neither time within
  3 seconds. …". A check answers "missing" in three cases: the browser said the monitor was not
  running, the recorder knew no monitor context in the main frame and so asked nothing, or a CDP
  command failed. None of them is a time-out, so when either check answered "missing" the run
  ends with the run-ended line alone and no time-out warning, even if the other check got no
  answer. The test "reports the monitor missing when the first check found it so and the second
  got no answer" pins this. After a wait, a check that gets no answer says the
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
- Known limit: a hostile page can still push a fake `CONSENT_STATE` update into GTM's debug queue
  itself, and that ends `waitForConsentUpdate` as if the banner had updated consent. On the accept
  path the run then captures the `after-consent` phase, and the summary's policy (`ruleFor` in
  `src/summarize/policy.ts`) opens the rest of the visit as if the acceptance took effect. That
  happens even when the banner never updated consent, so hits and cookies it should have held back
  are judged allowed. On every other path the rule stays restricted whatever the phase, so a forged
  update only moves where the phases split. gtm-preview's AGENTS.md, "What a hostile page can do
  to the record stream", says which records a page can forge or suppress.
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
slashes, so a report and its bundle can be moved together. `summarize` resolves it against the
report's own directory (`evidenceDirOf` in `src/summarize/load.ts`). `evidence.manifest` is
`manifest.json` itself, `{ path, bytes, sha256 }`, hashed after it was written, so the report pins
the whole bundle.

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
| Statements (golden files)  | `src/summarize/render.test.ts` against `src/summarize/fixtures/*.md`                               | nothing                          |
| Bundle and recorder        | `test/evidence.integration.test.ts`, `test/session-evidence.integration.test.ts`                   | Chromium                         |
| Runs and the command       | `test/run-audit.integration.test.ts`                                                               | Chromium                         |
| A missing click monitor    | `test/run-audit.monitor.integration.test.ts`, `test/run-audit.monitor-timeout.integration.test.ts` | Chromium                         |
| Against the test container | `test/run-audit.container.integration.test.ts`                                                     | Chromium and `GTM_AUTH_WNX8FFXW` |

The fixture reports for `summarize` are built in `src/summarize/fixtures/reports.ts` and parsed
with the report schema, one per path plus a warned, a failed, a no-evidence and a bare session
report. The two golden statements are compared byte for byte; after a deliberate wording change,
update them with `-u` and read the diff. The root `.prettierignore` keeps prettier off them.

CI has no Chromium, so every browser test skips there and must be run locally
(`pnpm browsers` once). The fixture site is a copy of gtm-preview's pattern with this package's
own pages and a server that always takes a free port, whatever `PORT` the shell sets (only
`pnpm fixture` names one): the Cookiebot-shaped banner (`cookiebot.html`, and `?update-on-load` for a page that
pushes a consent update while loading), the banner that slides in (`slow-banner.html`), and a
banner of labelled choices (`labels.html`: a label that wraps a checkbox, a label for a radio, and
a label in an open shadow root).

## Commands

Run these from this directory, or from the root with `pnpm --filter @anthnyalxndr/consent-audit`.

| Task                   | Command                                                     |
| ---------------------- | ----------------------------------------------------------- |
| Chromium (one time)    | `pnpm browsers`                                             |
| Run the command (dev)  | `pnpm dev run <scenario.json> --path none --evidence <dir>` |
| Summarize reports      | `pnpm dev summarize <report.json> ... --out <statement.md>` |
| Update golden files    | `pnpm vitest run src/summarize/render.test.ts -u`           |
| Build                  | `pnpm build`                                                |
| This package's checks  | `pnpm verify` (lint, typecheck, test)                       |
| One test file          | `pnpm vitest run src/phases.test.ts`                        |
| Serve the fixture site | `pnpm fixture`                                              |

## SDLC working agreements

The workspace's, as in gtm-preview's `AGENTS.md`: Conventional Commits with no attribution
trailer, a short-lived branch and a pull request for every change, tests with every change, never
`--no-verify` or a force push, and secrets out of the repository.
