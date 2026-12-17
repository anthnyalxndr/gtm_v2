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
   script runs, so every record the build pushes lands in our recorder.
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
environment was reauthorized: the CLI refetches once and retries. Codes do not expire and
unlock the unpublished container with full instrumentation, so they are secrets and never
appear in logs, reports, or the repo. Google tags (`G-`, `GT-`) serve their debug build to
anyone.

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
code is left out of the file unless `--include-auth` is passed on `run`. The root key
`gtmPreview` is ours and not Tag Assistant's: it states the session's consent path.

## Evidence bundles

`run --evidence <dir>` writes a directory a third party can check: dated screenshots, a video, the
cookie inventory, and a manifest that hashes them. The directory must be new or empty, so each
consent path needs its own. `record` refuses the flag.

The session has up to three phases. Each ends with a full-page screenshot and a cookie snapshot,
and with evidence on the session waits `settleMs` before each capture.

| Phase            | Captured                                                  | Hits it holds                                                                         |
| ---------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `before-consent` | once the start URL has settled, before any consent driver | from the start to the banner click, or to its own capture when no consent driver runs |
| `after-consent`  | once the consent driver has run and the page has settled  | from the banner click to its own capture                                              |
| `end`            | after the steps or flow driver and the settle             | everything later                                                                      |

- **`after-consent` exists only under `accept` and `decline`.** Under `none` and `gpc` the hits of
  the flow are in `end`, although nobody consented to them. Read a phase together with
  `report.consent.path`.
- **The banner click is the click event the page receives**, reported by a listener that runs before
  any page script, in every frame. Of the driver's clicks during `ctx.waitForConsentUpdate()` the
  last one counts. A click made by a script counts only when there was no ordinary one. The call
  itself is not the boundary: Playwright first waits for the button to be visible, still and
  uncovered, and a tracker can fire while the banner slides in. Such a hit is `before-consent`, and
  so is one that reaches us in the same millisecond as the click.
- **The report warns unless it saw exactly one click during that wait, an ordinary one.** Otherwise
  the click that ended the phase may not be the choice, and hits around it may be in the wrong phase
  in either direction. One case stays silent: a single ordinary click that was not the choice,
  followed by a choice that fires no click event. Keep the call to the one click that decides.
- **When no click is seen there**, because the driver clicks outside the helper or makes the choice
  another way, `before-consent` ends where the consent driver ended and the report carries a
  warning. That can count a consented hit as pre-consent, and never the other way round.
- **The report repeats the bundle.** `evidence` holds the directory as given, the manifest's `files`
  and `omitted`, and the cookie snapshot of each phase. Every hit has a `phase`. Without the flag
  neither field is written and the report is byte for byte what it was. Both are optional, so the
  report version stays 1.
- **A failed run keeps what it captured.** After the first capture the runner closes the context and
  writes the manifest before it reports the failure, so a bundle with no `end` files came from a run
  that did not finish. Before the first capture it deletes the video and leaves the directory empty.
- **A rejected environment code is retried only into an empty directory** (`code-retry.ts`). A site
  that loads GTM after consent is rejected after the first capture. The CLI then drops the cached
  code of each rejected container, `alsoInstrument` ones included, and asks for a new run into a
  new directory.

The bundle holds these files:

```
<timestamp>-<phase>.png            full-page screenshot
<timestamp>-<phase>.cookies.json   cookie jar without values
page@<id>.webm                     video, one per page the session opened
manifest.json                      versions, hashes, omitted videos
```

`src/session/evidence.ts` drives the phases. `src/evidence` underneath stands alone, and its call
order matters:

1. `startEvidence({ dir, label, browser })` creates the directory and refuses one that holds files.
2. `browser.newContext(contextOptionsFor(dir))` records a `.webm` per page into it.
3. `snapshot(page, label)` writes a full-page PNG. `cookies(context, pageUrl, label)` writes
   `<timestamp>-<label>.cookies.json`. Both return the file name.
4. Close the context, then call `finish()`. It throws while a context it captured from is open.
   After `browser.close()` or a crash Playwright reports everything closed while ffmpeg is still
   writing the video, so `finish()` waits up to 30 seconds until each `.webm` is exactly as long
   as its own header declares (`video.ts`).

- **A video that is still incomplete after the 30 seconds** makes `finish()` throw an
  `IncompleteVideoError` that names the file. If the recording may still complete, call `finish()`
  again. If it was cut off, delete the file and call `finish()` again.
- **`finish({ omitIncomplete: true })`** does not throw for such a video. It keeps the incomplete file on disk and
  leaves it out of `files`. The runner uses this, because its process ends before anyone could
  delete a file and retry. When the run succeeds, its report carries a warning for each one.
- **`omitted` in the manifest** lists every recording that was expected and is not in `files`, as
  `{ path, reason }`. The reason says whether the recording was cut off, whether its file was deleted,
  or whether no file was ever written. An empty list means every recording is in the bundle.
- **File names** start with the UTC time in ISO 8601 basic format (`20261216T194800.000Z`),
  because Windows does not allow the colons of the extended format.
- **Cookie values never reach disk.** The page URL is stored without its query and fragment,
  since Google's `_gl` parameter carries cookie values. `expires` is an ISO timestamp, or null
  for a session cookie.
- **Party** compares the cookie's domain with the page's registrable domain. Chromium supplies
  that domain: `registrable-domain.ts` finds the shortest parent domain that accepts a cookie, in
  a throwaway context whose requests are all answered locally.
- **`manifest.json`** lists every file except itself and the omitted videos. `createdAt` is when
  the bundle was started.

## Tech stack

- TypeScript (strict), Node 22, pnpm workspace (`workspace:^` on `@anthnyalxndr/gtm-client`)
- `playwright` (library, not `@playwright/test`) drives Chromium. `pnpm browsers` downloads it.
  No unit test needs it. The run-session integration test is skipped unless its auth
  environment variable is set, and the two evidence ones are skipped when Chromium is not
  installed, as in CI.
- `zod` validates scenario files and Tag Manager API responses at the boundary
- Vitest for unit tests. tsx runs the CLI in dev, tsup bundles it.
- No HTTP server. The entry point is a CLI (`src/index.ts`, bin name `gtm-preview`).

## Commands

Run these from this directory. From the workspace root, prefix each with
`pnpm --filter @anthnyalxndr/gtm-preview` (or `cd packages/gtm-preview`). `pnpm install` runs at
the workspace root, and the pre-commit hook runs the workspace's `pnpm verify`, which builds,
typechecks, lints and tests every package including this one.

| Task                       | Command                                                |
| -------------------------- | ------------------------------------------------------ |
| Chromium (one time)        | `pnpm browsers`                                        |
| Run the CLI in dev         | `pnpm dev run scenarios/<name>.json --out report.json` |
| Build                      | `pnpm build`                                           |
| Run built CLI              | `pnpm start run scenarios/<name>.json`                 |
| This package's checks      | `pnpm verify` (lint, typecheck, test)                  |
| Tests                      | `pnpm test`                                            |
| One test file              | `pnpm vitest run src/cli/parse-args.test.ts`           |
| One test by name           | `pnpm vitest run -t "parses run with --out"`           |
| Watch tests                | `pnpm test:watch`                                      |
| Lint                       | `pnpm lint`                                            |
| Typecheck                  | `pnpm typecheck`                                       |

## Architecture to keep as the code grows

- **Scenarios are data, plus an optional driver.** A scenario names the start URL, the
  container and environment, and either JSON steps or a `driver` module (default export
  `async (page, ctx) => {}`, usually pasted from the Playwright recorder). Drivers are executed
  code. Scenario files live under `scenarios/`.
- **A scenario names its consent path, and the report repeats it.** `consent.path` is `none`
  (default), `accept`, `decline` or `gpc`. `accept` and `decline` run a consent driver that
  clicks the site's banner, after the start URL loads and before the steps or flow driver.
  `gpc` sends `Sec-GPC: 1` on every request and sets `navigator.globalPrivacyControl`, and clicks
  nothing. We never push a Consent Mode update ourselves, so a grant in a report came from the
  page (ADR 0004). The reusable banner drivers are in `scenarios/flows/consent/`, and the signals
  are in `src/session/consent.ts`.
- **Records stream to Node as they happen.** The init script calls an exposed binding for
  every debug record and dataLayer push, so nothing is lost on navigation. The in-page arrays
  exist only for `waitForFunction` polling within one page.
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
- Consent Mode changes which tags fire. A scenario with consent path `none` tests the page's
  default. Each event's `consent` in the report holds the state GTM saw at that event.
- A banner may store the choice before it updates consent, so the `CONSENT_STATE` update can
  arrive after the click returns. A page may also push an update while loading. A consent driver
  makes its click inside `ctx.waitForConsentUpdate(() => button.click())`, which waits for the
  update that comes after the click.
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
8. **Record decisions** worth keeping. Decisions about this package's internals go in `docs/decisions/` (ADRs 0001 to 0004 are there); decisions that touch the workspace go in the root `docs/decisions/`.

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
