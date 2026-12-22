# AGENTS.md

> Single source of truth for this package. `CLAUDE.md` points here. Keep this file current;
> it is read by every coding agent.

This package lives in the gtm workspace (`packages/gtm-preview` of `anthnyalxndr/gtm_v2`),
beside `gtm-model`, `gtm-client`, `gtm-apply` and `gtm-recipes`. The hooks, the verify gate,
CI, the task issues and the decision log are the workspace's, at the repository root.
It was a standalone repository until 2026-10-06; its history is intact under this directory
and the move is recorded in the workspace's `docs/decisions/decision-13`. Paths in this
file are relative to this directory. The one exception is `docs/decisions/decision-13`, which is the
workspace decision at the repository root; this package's own ADRs live in `docs/decisions/` here.

## Project

**GTM Preview** runs a Google Tag Manager (GTM) preview session with no human in the loop.
Given a container and a target site, it loads pages, performs interactions, and reports which
dataLayer events occurred, which tags fired or should have fired, and what each tag sent over
the network.

## The core decision: read GTM's own debug feed, headless

The product loads the container's **debug build** in Playwright and reads the records it
pushes. That build is what Tag Assistant displays; we skip Tag Assistant and own the queue
ourselves. Full findings with reproduction scripts: `docs/research/2026-09-19-gtm-debug-feed.md`
and `docs/spikes/debug-queue/`. Decision record: ADR 0003.

How it works, in order:

1. The site's snippet requests `gtm.js?id=<container>`. A Playwright route rewrites that
   request to add `gtm_auth=<environment code>&gtm_preview=env-<n>&gtm_debug=x`. Google
   returns the debug build. Without the code it returns 403.
2. An init script defines `window["google.tagmanager.debugui2.queue"]` before any page
   script runs, so every record the build pushes lands in our recorder. It hands each record to
   a CDP isolated world, which passes it to Node. See "What a hostile page can do to the record
   stream" below.
3. The build runs immediately and emits, because the debug signal is only on the container
   request, not the page. If a page does carry a signal (a stale `__TAG_ASSISTANT` cookie),
   the build pushes `CONTAINER_STARTING` with a `data.resume` function and waits; the
   recorder calls it. Routes abort Google's `debug/bootstrap` and `debug/badge` scripts so
   nothing contacts Tag Assistant.
4. Records arrive per event: `EVENT_STARTED`, `MACRO_RESOLVED` (every trigger with its
   predicate results and pass/fail), `TAG_STARTED` (execute, blocked, suppressed) with
   resolved parameters, `TAG_STATUS` (succeeded, failed, exception), `TAG_BLOCKED`,
   `GTAG_HIT`, `CONSENT_STATE`, and more. Every record carries a `version`, but its value
   varies by container and build (GTM containers have reported `"2"` and `"16"`, Google tags
   `"2"` and `"3"`), so nothing may branch on it. The record shapes have been the same
   throughout.
5. Every Google tag the page loads (`gtag/js`, `gtag/destination`) is rewritten to its debug
   build too by adding `gtm_debug=x`; no code is needed for those. Each Google tag then
   reports as its own container (`containerProduct: "OGT"`) in the same queue, and its
   `GTAG_HIT` records tie the GA4 and Ads hits it sends to the event that caused them. The
   GTM container's own feed reports hits only for endpoints its runtime owns.
6. A request listener records every vendor hit that left, or would have left, the browser.
   Hits are attributed to events by the runtime's own hit records first (matched on
   identifying parameters, since the request on the wire gains timing parameters and may go
   to a second host), then by time to the nearest earlier GTM event, preferring one within
   two seconds that has a tag able to explain the hit.

Hits are governed by a per-run policy. `dry` (default) aborts every vendor hit inside the
browser; the debug stream is unchanged because GTM reports success when tag code finishes,
not when the network call lands. `debug` lets hits out and appends `_dbg=1` to GA4 collect
requests so they show in DebugView. `live` lets hits out untouched, except that it strips the
`_dbg=1` the Google tag's debug build adds to its own hits. Only GA4 has a debug
flag: in `debug` and `live` modes, Ads, Floodlight, and Meta hits are real conversions.

To exercise **unsaved** workspace changes, `--workspace <name>` previews that workspace
(`workspaces.quick_preview`) and runs against the environment of type `workspace` that GTM
creates or reuses for it. No version is created, and the environment is found by the
`workspaceId` it points at, never by its name (GTM names it `Preview Environment <n>
<timestamp>`). The environment is a snapshot of the workspace at the moment of the preview
call, so the CLI previews immediately before every session. This replaced creating a version,
which burned a version number and made GTM replace the workspace with a fresh one of a
different id (verified on GTM-WNX8FFXW, 2026-09-23; task 19).

Environment authorization codes come from the Tag Manager API (`environments.list`) through
`@anthnyalxndr/gtm-client` (`src/auth/environment-codes.ts`), requested with the readonly
scope only and cached owner-only under `~/.config/gtm-preview/`. The client's OAuth token in
`~/.config/gtm-apply/` is shared with gtm-apply. Every container has Live (env 1) and Latest
(env 2); a scenario names one. A 403 from the container with a cached code means the
environment was reauthorized: the CLI drops the cached code of every container that was refused,
fetches every code that comes from the API again, and retries once. Codes do not expire and unlock the unpublished container with full
instrumentation, so they are secrets and never appear in logs, reports, or the repo. Google tags
(`G-`, `GT-`) serve their debug build to anyone.

Two reasons this replaced the earlier plan to predict firing from the API (ADR 0002):
prediction was an inference and this is GTM's verdict, and the dependency is a versioned
data protocol rather than a UI to scrape.

## Tag Assistant import files

`buildTagAssistantExport` in `src/export/tag-assistant.ts` writes the document Tag Assistant's
"Export session" produces, so a headless run opens through its "Import session" menu (no login
needed, read-only). Verified on 2026-09-19: events, built-in trigger badges, container details,
tag cards with parameters, firing triggers with evaluated filters, and variables all render.
The shape is pinned by `src/export/fixtures/tag-assistant-export-shape.json`, a key-and-type
signature taken from a real export (no data). Display names and thumbnails for templates come
from `src/export/templates.ts`; unknown template ids fall back to the id. The authorization
code is left out of the file unless `--include-auth` is passed on `run`.

## Library entry and run hooks

Another package in this workspace can run a session itself. It depends on this one with
`workspace:^` and imports `@anthnyalxndr/gtm-preview/lib` (`src/lib.ts`). That entry exports:

- `runSession`, `RunOptions`, `ContainerLoadError` and `HookError`
- the scenario schema, `loadScenario`, and `runnableFromEnv`, which readies a scenario whose
  codes come from environment variables
- `buildReport`, which turns what `runSession` returns into a `SessionReport`
- the `Driver` and `DriverContext` types, and every report type and zod schema

The import resolves to `dist/`, so run `pnpm build` after a change here before using it from a
sibling. Resolving codes through the Tag Manager API is still private to the CLI (`prepare` in
`src/cli/prepare.ts`).

`RunOptions` takes these hooks, all optional, in the order they apply:

| Hook             | When                                                                             |
| ---------------- | -------------------------------------------------------------------------------- |
| `contextOptions` | Passed to `browser.newContext`, for example `extraHTTPHeaders` or `recordVideo`  |
| `initScripts`    | Script sources added to the context before its first page; failures go unseen    |
| `onContext`      | `(context)`, after the context opens and before its first page                   |
| `afterLoad`      | `(page, ctx)`, after the start URL loads and before the steps or the flow driver |
| `beforeClose`    | `(page)`, after the steps or driver and `settleMs`, before the context closes    |

- **A hook that throws ends the run.** `runSession` then resolves with what it had captured.
  `failedHook` names the hook, on the session and on the report built from it, and the first
  entry in `errors` is its message. Check `failedHook`, not the text: `errors` also holds
  ordinary warnings. `contextOptions` the browser refuses count as a failed hook. An init script
  that throws or does not parse is not reported, and the run goes on as if it had worked.
- **A container rejected during a hook, a step or the driver wins.** When one of those fails
  after a container was refused, `runSession` rejects with `ContainerLoadError`, so the CLI can
  refetch the code. A rejected container, a failed step and a failed driver all make
  `runSession` reject, and `beforeClose` does not run after any of them.
- **`runSession` closes the context before it resolves**, so a video or HAR file requested in
  `contextOptions` is complete by then.
- **A HAR file can hold an authorization code.** The debug build that Google returns for
  `gtm.js` contains the environment's code. `runSession` removes codes only from what it returns.
  With `recordHar` and the default content setting, the code is in that entry's response body.
  With `content: 'attach'` it is in a file written beside the HAR. Record with
  `recordHar: { path, content: 'omit' }` before a HAR goes anywhere a code must not.
- **`ctx.waitForRecord(predicate, action, timeoutMs?)`** starts `action` and resolves with the
  first debug record captured after it began that `predicate` accepts. A record the page pushed
  while loading does not count. Flow drivers get it too, beside `ctx.waitForEvent`. It compares
  the page's clock with Node's, so it needs the real clock. With a page clock set in the past,
  for example by `context.clock.setFixedTime`, it ignores every record and times out.

Hooks stay generic. This package records what GTM and the browser did, and a judgement about what
a site should have done belongs in the package that calls it.

## What a hostile page can do to the record stream

The site under test is not trusted. A page can be written to defeat the tool, for example to make
a consent update seem to come before the visitor chose. This section says what such a page can
and cannot do to the records and pushes that reach Node. `test/hostile-page.integration.test.ts`
pins each statement against `test/fixtures/site/hostile.html`.

How a record reaches Node:

- The main-world half is `debugQueueInitScript` in `src/session/debug-queue.ts`, added with
  `page.addInitScript`, which runs it in every frame before the frame's own scripts. It has to be
  in the page's world. GTM's debug build pushes to `window["google.tagmanager.debugui2.queue"]`
  and the page pushes to `window.dataLayer`, and both are globals of that world.
- The isolated-world half is `isolatedChannelScript`, installed by `openRecordChannel` in
  `src/session/record-channel.ts` through a CDP session of its own: `Page.addScriptToEvaluateOnNewDocument`
  with `worldName` and `runImmediately`, and `Runtime.addBinding` with `executionContextName`. The
  world shares the DOM with the page and none of its JavaScript. Only that world can call the
  binding. The world's name, the binding's name and the other names of the channel are random
  for each session (`newChannelNames`), and appear in no report, export or log
  (`test/no-leak.integration.test.ts`).
- The two halves meet on a comment node before the page's first script runs. Whichever half runs
  first puts the node in the document with a random marker, and the other takes it out at once.
  From then on only the two halves hold the node. The main world writes each item into the node's
  text and dispatches an event on it. An event on a node outside the document reaches only that
  node's own listeners, and only the two halves can add them. Putting the node in the document can
  run the other half at once, inside `appendChild`, so each half adds its listeners first.
- A same-origin frame's initial about:blank can give way to the frame's real document in the same
  window, for example when the parent reads the frame's `contentWindow` right after inserting it.
  Neither half runs again then, and the node stays with the old document, where no listener
  fires. So before each hand-off, and on each check, the node is adopted into the window's current
  document. Adopting keeps its listeners and does not put it in the tree.
- Every item carries a number, given when it is queued, after any getter of the page's that the
  copy ran. The isolated world marks the node once its binding call has returned. An item that
  was not taken is handed off again, first from a microtask and then from timers with a growing
  delay up to a second, and the items after it wait behind it. The order and the capture time
  stay those of the push, and Node drops only a number it has already seen. This covers a push
  made so deep in the stack that the binding call overflows it. A page can cancel the timers but
  not the microtask, and a timer long overdue is replaced at the next push. A document that goes
  away hands off what it still holds on a `pagehide` the browser fired; one the page dispatches
  itself is ignored. The hand-off never runs inside itself, so a getter of the page's that
  dispatches events or pushes during a copy cannot make it skip an item.
- A push with too little stack left for the hook to make a queue entry takes one of eight entries
  made in advance, which calls nothing, and is copied later from a fresh stack. It gets the time
  and URL of the last item the hook queued before it, the nearest earlier ones the hook knows, so
  capture times stay in order. The error runs one way: such a record can look earlier than it was,
  by any amount, and as if from an earlier URL, never later. See the exception under "A hostile
  page cannot".
- A copy that fails for any reason but a stack overflow, such as a cycle, a BigInt or a getter
  that throws, keeps only the record's type at once, so it cannot hold up the queue.
- A `CustomEvent` on `window` or `document`, even under a random name, would not be enough. Such
  an event passes through objects the page can reach, so a capture listener the page added first
  can stop it, and the page can dispatch one of its own.
- `runSession` no longer calls `exposeBinding`, so Playwright puts no
  `__playwright__binding__controller__` in the page.

A hostile page cannot:

- Call the channel's binding, learn its name or the world's, or replace it. A record forged
  through Playwright's binding controller does not reach Node and does not end a `waitForRecord`,
  and replacing the controller's `callBinding` drops nothing.
- Drop or alter a record that reaches the queue by replacing builtins after the init script ran.
  The queue's `push` cannot be replaced or deleted, and the queue global cannot be redefined. The
  hook copies each record with references it took before the page's first script, reads only own
  properties, and ignores `toJSON`. It sets `capturedAt`, `pageUrl` and `pageTitle` after the
  record's own fields, so a record cannot choose its capture time or URL. One exception: a push
  made within a few frames of the stack limit can take a spare entry, and then gets the time and
  URL of the last item queued before it. Nothing bounds that gap, so the record can look earlier
  than it was, never later. consent-audit could then place it in an earlier phase, and a
  `waitForRecord` whose action began after that earlier time ignores it. A page can choose that
  time: any earlier moment at which an item was queued, by pushing one then, queuing nothing else,
  and then pushing that deep. It can never choose a later moment. The review of PR 101 could not
  reach this path from a page in 5 runs. The script is strict,
  so a getter of the page's that a copy calls cannot reach the hook's functions through `caller`.
- Stop a record from reaching Node by breaking the in-page copy, for example by freezing
  `__gtmPreviewRecords` or by putting a `get` field on `Object.prototype`. The hook hands each item
  off before it writes the in-page copy, the copy may fail on its own, and its property
  descriptors have no prototype.

A hostile page can:

- Forge any record by pushing it into the debug queue itself, for example
  `window["google.tagmanager.debugui2.queue"].push({ messageType: "CONSENT_STATE", command: "update", ... })`.
  The queue is a global of the page's world that GTM's own build must be able to push to, and
  nothing tells the page's push from GTM's. Such a record is recorded like any other and ends a
  `waitForRecord` that accepts it. A same-origin frame can push into its own queue the same way.
  This holds for every record type, CONSENT_STATE updates included.
- Change what GTM itself reports. GTM's debug build runs in the page's world, so the page can keep
  it from loading or patch the builtins it calls, so that it builds other records or none. A
  page can also send GTM real consent commands, which GTM then reports truthfully.
- Forge or hide dataLayer pushes. Anything the page pushes is a real push. The page can replace
  `dataLayer.push` or redefine `window.dataLayer`, so that later pushes skip the wrapper.
- Write the in-page arrays `__gtmPreviewRecords` and `__gtmPreviewDataLayer`. `waitForEvent`, the
  step and the driver's, polls the first of them, so a page can end a `waitForEvent` with a record
  it wrote there. `waitForRecord` reads only what reached Node.
- Keep a record out by pushing it with almost no stack left, so that the push itself throws in
  the page. GTM's own build would see such a push fail too. A push that returns normally is kept.
  `test/hostile-page.integration.test.ts` pushes from each of the 300 frames up from the limit
  and requires that none of the pushes that returned is lost. In 13 runs of that probe, 10
  headless and 3 headed, none was lost, and the 2 to 4 deepest pushes threw in the page. Before
  the retry (f10848d) dozens were lost, and before the spare entries (e7e2fde) the deepest one
  sometimes was. A page that makes more than eight such pushes before the hook gets a fresh stack
  runs out of spare entries, and those pushes are dropped with the warning below.
- Make a record arrive with only its type, and the tool's copy of a dataLayer push disappear, with
  a getter that throws only when the tool copies the object. On GTM-WNX8FFXW, GTM keeps the page's
  own pushed object inside its `DATA_LAYER` record, so GTM goes on working, but that record
  arrives with only its type. The tool's dataLayer copy of that push is missing, with no warning,
  and so is the copy of a consent update pushed with such a trap. GTM's `GTAG_COMMAND` and
  `CONSENT_STATE` records hold GTM's own copies, so the consent data in them still arrives. The
  tool behaved the same before this channel. A getter that throws an error dressed as a stack
  overflow adds nothing to this: the copy is tried once more from a fresh stack, and then keeps
  only the type like any other that throws.
- Make the tool drop records by pushing more than 10,000 items while the two halves cannot pass
  them on, for example before they have met. The main world holds at most 10,000 and drops the
  rest. It sends the count to Node as an item of its own once there is room, and in its answer to
  each check, so it arrives even from a document that goes away first. `errors` then says that
  some records or pushes in that frame were dropped, naming the main frame "the page" as the other
  channel warnings do.
- Drop or alter the records of a frame that runs in another process. Chromium does that for a
  frame from another site in a headed run; the headless shell does not. Such a frame is a target
  of its own, and the isolated half reaches it only after its scripts may have run, so the page
  may find the meeting node first. When a record comes through such a frame, the report warns
  and names the frame's origin. A sandboxed frame has an opaque origin, and the warning names it
  as a sandboxed frame with an opaque origin instead. Node decides which documents are late: a
  document whose isolated world `runImmediately` made existed before the setup, and so does a
  world whose creation Node never saw. It does not trust the document's own loading state, which
  a page can reset with `document.open()`. A frame that keeps the isolated half from meeting the
  main-world half loses its records with no warning.

Popups the page opens get neither half of the channel, so records from a popup are not captured
at all, and nothing warns about it.

After the start URL loads, and again when the session ends, `runSession` asks every frame's
isolated world whether the main-world half still answers it. Asking also hands off what a frame
still holds, so items a busy page left waiting reach Node by then. The answer says how many items
are still waiting and how many were dropped. `errors` names a frame that does not answer twice,
200 ms apart, or that still holds items both times: the main frame as "the page", any other by
its origin.

## Tech stack

- TypeScript (strict), Node 22, pnpm workspace (`workspace:^` on `@anthnyalxndr/gtm-client`)
- `playwright` (library, not `@playwright/test`) drives Chromium. `pnpm browsers` downloads it.
  No unit test needs it. The run-session integration test is skipped unless its auth
  environment variable is set, and the hooks one is skipped when Chromium is not installed, as
  in CI.
- `zod` validates scenario files and Tag Manager API responses at the boundary
- Vitest for unit tests. tsx runs the CLI in dev, tsup bundles it.
- No HTTP server. The entry points are a CLI (`src/index.ts`, bin name `gtm-preview`) and a
  library (`src/lib.ts`).

## Commands

Run these from this directory. From the workspace root, prefix each with
`pnpm --filter @anthnyalxndr/gtm-preview` (or `cd packages/gtm-preview`). `pnpm install` runs at
the workspace root, and the pre-commit hook runs the workspace's `pnpm verify`, which builds,
typechecks, lints and tests every package including this one.

| Task                  | Command                                                |
| --------------------- | ------------------------------------------------------ |
| Chromium (one time)   | `pnpm browsers`                                        |
| Run the CLI in dev    | `pnpm dev run scenarios/<name>.json --out report.json` |
| Build                 | `pnpm build`                                           |
| Run built CLI         | `pnpm start run scenarios/<name>.json`                 |
| This package's checks | `pnpm verify` (lint, typecheck, test)                  |
| Tests                 | `pnpm test`                                            |
| One test file         | `pnpm vitest run src/cli/parse-args.test.ts`           |
| One test by name      | `pnpm vitest run -t "parses run with --out"`           |
| Watch tests           | `pnpm test:watch`                                      |
| Lint                  | `pnpm lint`                                            |
| Typecheck             | `pnpm typecheck`                                       |

## Architecture to keep as the code grows

- **Scenarios are data, plus an optional driver.** A scenario names the start URL, the
  container and environment, and either JSON steps or a `driver` module (default export
  `async (page, ctx) => {}`, usually pasted from the Playwright recorder). Drivers are executed
  code. Scenario files live under `scenarios/`.
- **Records stream to Node as they happen.** Every debug record and dataLayer push goes from the
  main-world init script to an isolated world and from there through a binding to Node, so
  nothing is lost on navigation. Do not go back to Playwright's `exposeBinding` for this: it puts
  a controller in the page's world that the page can call or replace. The in-page arrays exist
  only for `waitForFunction` polling within one page.
- **One `SessionReport` shape.** Ordered events, each with GTM's tag verdicts, observed hits,
  page URL, timestamp, and mismatches. JSON is the primary output. Any HTML or terminal view,
  and any export to another tool's format, is a renderer over that JSON.
- **Mismatches are the finding.** `src/report/mismatches.ts` compares verdicts with hits per
  GTM event: a hit-sending tag (GA4 event, Ads, Floodlight, image) that executed with no hit
  in its window, or a hit attributed by time with no executed tag that could explain it. A hit
  the runtime reported itself is never "without a tag". Hits that leave before GTM's first
  event are listed as unattributed. `--fail-on-mismatch` makes `run` exit 3. Summary counts
  describe the GTM container only; Google tag containers' internal activity tags are kept out
  of them.
- **Events are keyed by container, load, id, and name.** Ids restart on every page load, each
  container numbers its own events, and GTM can reuse an id within a load for a different
  event name.
- **A scenario can name more than one container.** `container` is the primary, the one the
  summary counts describe; `alsoInstrument` lists further GTM containers on the page, each with
  its own environment and code. A GTM container the scenario does not name loads its production
  build and reports nothing, so the run records a warning naming its id rather than letting it
  look like a container with no tags.
- **Environment codes come from the API or the operator, never from scenario files.**
  Scenarios name an environment; the resolver fetches and caches its code. `authCodeEnv` is
  the escape hatch for a code handed over without API access.
- **Record parsing is a pure function.** Raw queue records in, `SessionReport` out. No
  browser, no network. Most unit tests belong here, and captured record fixtures from real
  containers accumulate under `src/**/fixtures/`.
- **Browser work is thin.** Code that touches a `Page` only collects raw events and requests
  into plain objects. Everything after that is testable without a browser.
- **Secrets stay out of scenario files.** The `gtm_auth` token and any Google OAuth credentials
  live in `.env` (untracked). Scenario files reference them by environment variable name.

## GTM mechanics worth knowing

- Environment preview parameters select which container version loads. They do not turn on the
  debug pane. Environment selection and debug mode are independent.
- Tag Assistant's own connection works by opening the target URL with `gtm_debug=<ms
timestamp>` and `__TAG_ASSISTANT=<token>` and talking to the page through `window.opener`.
  We never use it. If the product ever needs to talk to Tag Assistant, that is the protocol.
- The GTM container's debug build does not mark GA4 hits with `_dbg=1`; in a real preview
  session Tag Assistant supplies `debug_mode` over its connection. The **Google tag's** debug
  build does mark the hits it sends, and since we load that build too, most GA4 hits already
  carry `_dbg=1` in every mode. That is why `live` strips it and `debug` sets it rather than
  assuming either.
- Consent Mode changes which tags fire. A scenario that sets no consent state tests the
  container's default, and the report should name which default applied.
- Server-side tagging containers add a hop: the browser hit goes to the tagging server, which
  fans out. Browser network capture sees only the first hop. Treat server containers as out of
  scope until the web container path is solid.

## SDLC working agreements

These are non-negotiable for all agents and humans:

- **Conventional Commits** — `<type>(<scope>): <desc>` (`feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `ci`, `build`, `revert`). **No `Co-Authored-By` trailer.**
- **Trunk-based** — work on a short-lived branch `<type>/<short-desc>`; **never commit directly to `main`**. Merge within 1–2 days.
- **Tests with every change** — production changes ship with test changes. Don't commit if tests fail.
- **Never** use `git push --force` or bypass hooks with `--no-verify`.
- **Security** — never commit secrets; `.env*`, `*.pem`, `*.key`, `*_rsa`, `*.p12` are gitignored. Check `git diff --cached` before committing. Never read/print `.env` files.
- **Hooks** are the workspace's (`.husky/` at the root): lint-staged with Prettier and this package's ESLint, then `pnpm verify`; commitlint on the message.
- **Tasks** are GitHub issues in anthnyalxndr/gtm_v2, and `gh task ready` lists the ones an agent may start. This package's own backlog was retired on 2026-10-06, and `docs/gtm-preview-backlog-history.md` maps its ids to the ones here. **What is next** lives in the pinned Plan issue in anthnyalxndr/gtm_v2-tasks (`gh task plan show`), and `task-next` reads it first.

## Suggested workflow loop

For any non-trivial change, follow this loop (skills are Claude Code superpowers skills):

1. **Brainstorm** the design — `superpowers:brainstorming` (→ spec in `docs/superpowers/specs/`).
2. **Plan** — `superpowers:writing-plans` (→ plan in `docs/superpowers/plans/`).
3. **Implement test-first** — `superpowers:test-driven-development`.
4. **Debug systematically** when something breaks — `superpowers:systematic-debugging`.
5. **Self-review** before claiming done — `superpowers:verification-before-completion` (run the actual commands).
6. **Request review** — `superpowers:requesting-code-review` and/or `/code-review`.
7. **Commit & PR** — `commit-commands:commit-push-pr` (Conventional Commits).
8. **Record decisions** worth keeping. Decisions about this package's internals go in `docs/decisions/` (ADRs 0001 to 0003 are there); decisions that touch the workspace go in the root `docs/decisions/`.

## Tooling (skills / plugins to reach for)

- `context7` for current Playwright and Tag Manager API docs. Playwright's request
  interception and `addInitScript` APIs change between versions, so check before relying on
  memory.
- The `Google_Tag_Manager` MCP tools (`gtm_tag`, `gtm_trigger`, `gtm_variable`,
  `gtm_environment`, `gtm_workspace`) reach the same Tag Manager API the product uses. Inspect a
  real container with them before writing code against its shape.
- The Playwright and Chrome DevTools MCP servers let you open a target page, watch dataLayer
  pushes, and inspect hits by hand. Prototype a flow there, then write it as code with a test.
  Do not leave a flow living only in a conversation.
- `systematic-debugging` for runtime issues.
- Always available: `superpowers:*`, `commit-commands:*`, `code-review`, `pr-review-toolkit:*`.

## Learned User Preferences

_Append durable preferences the user expresses (one bullet each, with the why).
These persist across sessions and apply to how you work in this repo._

<!-- e.g. - Prefer X over Y because … -->

## Learned Workspace Facts

_Append durable, non-obvious facts about this codebase (architecture, gotchas,
env quirks) as you discover them. Verify a fact still holds before relying on it._

<!-- e.g. - The build fails if DB is unreachable because … -->
