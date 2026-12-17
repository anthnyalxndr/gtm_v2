# 4. A scenario names its consent path, and we never inject consent

- **Status:** accepted
- **Date:** 2026-12-16
- **Issues:** anthnyalxndr/gtm_v2#84, which settles anthnyalxndr/gtm_v2#74

## Context

Consent Mode decides which tags fire, so proof that a site honours consent needs one run per
consent state. Each report has to say which state its run exercised. The spike in
`docs/spikes/consent/` left two routes open:

- Push Consent Mode updates ourselves. This gives the same result every time and needs no
  knowledge of the banner. It does not test the site's own consent wiring, and it can show tags
  that no consenting visitor would trigger.
- Click the site's real banner. This tests the wiring. It needs to know the banner, and it fails
  when the banner does not appear.

Global Privacy Control (GPC) is a third case. The browser sends it and the visitor clicks
nothing.

## Decision

A scenario has a `consent` field with one of four paths.

| Path      | What the run does                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `none`    | Nothing. This is the default.                                                                                                         |
| `accept`  | Runs the named consent driver, which clicks the banner's accept button.                                                               |
| `decline` | Runs the named consent driver, which clicks the banner's decline button.                                                              |
| `gpc`     | Sends `Sec-GPC: 1` with every request and sets `navigator.globalPrivacyControl` to `true` in every page and frame. Clicks no banner. |

- **Banner clicks are the mechanism for `accept` and `decline`.** The consent driver is a
  recorded module with the same shape as a flow driver. It runs after the start URL loads and
  before the scenario's steps or flow driver, so either can be recorded without the other.
- **Injecting a Consent Mode update is not offered.** A grant in a report therefore came from the
  page under test.
- **The scenario schema refuses contradictions.** `accept` and `decline` need a driver. `none` and
  `gpc` refuse one.
- **The report states the path.** `SessionReport.consent` holds the path, the driver as the
  scenario spells it, and a `gpc` flag. The Tag Assistant file holds the same object under
  `gtmPreview.consent`, the one key in that file a native export does not have.
- **The report version stays 1.** `consent` is optional in the schema and always written. A report
  from before the field still parses, and a raw session from before it exports as path `none`.

## The recordings this rests on

Both drivers were recorded on 2026-12-16 with `gtm-preview record` and the test container
GTM-WNX8FFXW, against `test/fixtures/site/cookiebot.html`. No client site was used. The fixture
uses Cookiebot's element ids and pushes a `gtag('consent', 'update', …)` 300 ms after the click. A
scratch driver made each click during the recording, and the recorder generated the code.

| Driver                                           | What the recorder wrote                            | What GTM recorded                       |
| ------------------------------------------------ | -------------------------------------------------- | --------------------------------------- |
| `scenarios/flows/consent/cookiebot-accept.mjs`  | `getByRole('button', { name: 'Allow all' })` click | One consent update, all types granted   |
| `scenarios/flows/consent/cookiebot-decline.mjs` | `getByRole('button', { name: 'Deny' })` click      | One consent update, all types denied    |

Each recording was then edited in two places. The locator became the Cookiebot element id, because
the label changes with the site's language and settings. The click moved inside
`ctx.waitForConsentUpdate()`, because the flow would otherwise start before the update arrives.
The wait takes the click as its argument so that it counts only updates that come after it. A page
that pushes an update while loading would otherwise end the wait early.

## Consequences

- The drivers have not run against a live Cookiebot banner. The first run on a real site is the
  test of the element ids and of the wait.
- A consent driver that fails ends the run and no report is written. That includes a banner that
  does not appear, for example because the site shows it only in some regions.
- `ctx.waitForConsentUpdate()` needs GTM on the page before the choice. A banner that blocks GTM
  until consent needs a driver that waits for something else.
- The wait tells updates apart by time. An update the page pushes on its own between the button
  appearing and the click taking effect would still be taken for the visitor's.
- Path `none` means the scenario declared no consent path. It does not prove that nothing was
  clicked: `scenarios/flows/sjpools-contact.mjs` predates this field and accepts a banner itself.
- `navigator.globalPrivacyControl` is set by a page init script, which does not run in web workers.
- A flow recorded under a consent path leaves the banner click out, because the scenario already
  names the driver that makes it.
