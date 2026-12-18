# Consent statement for https://shop.example.com

- Site: https://shop.example.com
- Period covered: 2026-12-17T15:54:03.000-06:00 to 2026-12-17T15:54:57.000-06:00
- Google Tag Manager container: GTM-FIXTURE, environment 2
- Visits: 3, one per consent path: no choice, accept, decline

## How to read this statement

Each section below is one visit to the site by an automated browser that starts with no cookies. The visit is split into phases. Before consent runs from the moment the page opens until the visitor makes a choice on the consent banner, or, when no choice is made, until the first screenshot. After the choice runs from the choice until the page has settled and a second screenshot is taken. End of the visit covers the rest, up to the final screenshot.

A hit is a request the page tried to send to an advertising or analytics vendor. The statement judges what the page attempted. With its default setting the tool stops every hit inside the browser so that nothing reaches the vendor, and the outcome column says when it did.

The gcs value is the consent signal Google tags attach to their hits, copied from the hit as it was. In G100 the first digit after G1 is ad storage and the second is analytics storage, where 1 means granted and 0 means denied, so G100 means both were denied and G111 means both were granted.

The consent state is what Google Tag Manager itself recorded at each of its events during the phase.

The statement applies this policy:

- Before the visitor chooses, and for the whole visit after a decline, with Global Privacy Control, or when no choice is made, the site may send only cookieless pings and may set no tracking cookies. A cookieless ping is a hit from Google Analytics 4 or Google Ads whose gcs parameter is G100. Every other tracker must send nothing.
- After the visitor accepts, any hit and any cookie is allowed, but only when the run captured the phase after the choice. A run that ended before then does not show that the acceptance took effect, so the rest of its visit is judged as restricted.
- A restricted phase whose cookies were not captured in a snapshot cannot pass: its verdict is incomplete.
- A tracking cookie is any third-party cookie, or a first-party cookie that a known tracker sets, such as _ga from Google Analytics or _fbp from Meta.

A warning from the run is printed, in the run's own words, under the hit count of every phase it affects. A verdict that depends on a warning says it is qualified.

## No choice made (path none)

**Verdict: Incomplete.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping. No cookie snapshot was taken before consent, so its cookies were not checked. Not checked: no cookie snapshot was taken at the end of the visit.

- Report: `none.report.json`
- Visit: 2026-12-17T15:54:03.000-06:00 to 2026-12-17T15:54:17.000-06:00
- Start page: https://shop.example.com/
- Scenario: home page
- Global Privacy Control signal: not sent
- Vendor hits: stopped inside the browser, so none reached a vendor

### Before consent

Hits attempted: 1 (1 Google Analytics 4).

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |

No cookie snapshot was taken in this phase.

Consent state Google Tag Manager saw:

| Consent state | Google Tag Manager events |
| --- | --- |
| ad\_personalization denied, ad\_storage denied, ad\_user\_data denied, analytics\_storage denied | 1 (first: `gtm.js`) |

### After the choice

This path makes no choice on the banner, so the visit has no phase after a choice.

### End of the visit

Hits attempted: 1 (1 Google Analytics 4).

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |

No cookie snapshot was taken in this phase.

Consent state Google Tag Manager saw:

| Consent state | Google Tag Manager events |
| --- | --- |
| ad\_personalization denied, ad\_storage denied, ad\_user\_data denied, analytics\_storage denied | 1 (first: `page_view`) |

### What Google Tag Manager reported

Google Tag Manager recorded 2 events in container GTM-FIXTURE. Its tags ran 2 times, were blocked 1 time and failed 0 times. The page attempted 2 hits, of which 0 were sent to the vendor.

What Google Tag Manager decided for each tag of GTM-FIXTURE, by phase:

| Tag | Type | Before consent | After the choice | End of the visit |
| --- | --- | --- | --- | --- |
| GA4 - Configuration | `googtag` | ran 1 | none | ran 1 |
| Meta Pixel - PageView | `html` | blocked 1 | none | none |

Mismatches between Google Tag Manager's decisions and the hits: none.

### Evidence

No evidence bundle was captured for this run: there are no screenshots, cookie snapshots or recordings. The folder `none` holds only its manifest, `manifest.json`, 1318 bytes, SHA-256 `63bb9165872f064136483ec2a1072530a081ede311b4d5f038e6ffb3faa8f08a`.

## Consent accepted (path accept)

**Verdict: Pass, qualified by 2 warnings below.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping, and set no tracking cookies.

- Report: `accept.report.json`
- Visit: 2026-12-17T15:54:23.000-06:00 to 2026-12-17T15:54:37.000-06:00
- Start page: https://shop.example.com/
- Scenario: home page
- Script that made the choice: `flows/consent/cookiebot-accept.mjs`
- Global Privacy Control signal: not sent
- Vendor hits: stopped inside the browser, so none reached a vendor

### Before consent

Hits attempted: 1 (1 Google Analytics 4).

> Warning: evidence: video video/page-1.webm was left out: its declared length is 3 seconds but it holds 41 seconds of frames

> Warning: evidence: The tool saw 2 clicks while the consent choice was being made (2 ordinary, 0 made by a script) and cannot tell for certain which click, if any, was the choice. Hits sent around the time of the choice may be in the wrong phase, in either direction.

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |

Cookies present when the snapshot was taken at 2026-12-17T21:54:07.500Z, on https://shop.example.com/:

First-party cookies: none.

Third-party cookies: none.

Consent state Google Tag Manager saw:

| Consent state | Google Tag Manager events |
| --- | --- |
| ad\_personalization denied, ad\_storage denied, ad\_user\_data denied, analytics\_storage denied | 1 (first: `gtm.js`) |

### After the choice

Hits attempted: 3 (1 Google Analytics 4, 1 Google Ads, 1 Meta Pixel).

> Warning: evidence: video video/page-1.webm was left out: its declared length is 3 seconds but it holds 41 seconds of frames

> Warning: evidence: The tool saw 2 clicks while the consent choice was being made (2 ordinary, 0 made by a script) and cannot tell for certain which click, if any, was the choice. Hits sent around the time of the choice may be in the wrong phase, in either direction.

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G111` | allowed |
| Google Ads | `www.google.com/ccm/collect` | stopped by the tool, not sent | `G111` | allowed |
| Meta Pixel | `www.facebook.com/tr` | stopped by the tool, not sent | not sent | allowed |

Cookies present when the snapshot was taken at 2026-12-17T21:54:10.000Z, on https://shop.example.com/:

First-party cookies (5):

| Name | Domain | Expires | Tracking cookie |
| --- | --- | --- | --- |
| `CookieConsent` | .shop.example.com | 2027-12-17T21:54:08.000Z | no |
| `_ga` | .shop.example.com | when the browser closes | yes |
| `_ga_FIXTURE` | .shop.example.com | when the browser closes | yes |
| `_gcl_au` | .shop.example.com | when the browser closes | yes |
| `_fbp` | .shop.example.com | when the browser closes | yes |

Third-party cookies (1):

| Name | Domain | Expires | Tracking cookie |
| --- | --- | --- | --- |
| `IDE` | .doubleclick.net | when the browser closes | yes |

Consent state Google Tag Manager saw:

| Consent state | Google Tag Manager events |
| --- | --- |
| ad\_personalization granted, ad\_storage granted, ad\_user\_data granted, analytics\_storage granted | 1 (first: `cookie_consent_update`) |

### End of the visit

Hits attempted: 1 (1 Google Analytics 4).

> Warning: evidence: video video/page-1.webm was left out: its declared length is 3 seconds but it holds 41 seconds of frames

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G111` | allowed |

Cookies present when the snapshot was taken at 2026-12-17T21:54:13.000Z, on https://shop.example.com/:

First-party cookies (5):

| Name | Domain | Expires | Tracking cookie |
| --- | --- | --- | --- |
| `CookieConsent` | .shop.example.com | 2027-12-17T21:54:08.000Z | no |
| `_ga` | .shop.example.com | when the browser closes | yes |
| `_ga_FIXTURE` | .shop.example.com | when the browser closes | yes |
| `_gcl_au` | .shop.example.com | when the browser closes | yes |
| `_fbp` | .shop.example.com | when the browser closes | yes |

Third-party cookies (1):

| Name | Domain | Expires | Tracking cookie |
| --- | --- | --- | --- |
| `IDE` | .doubleclick.net | when the browser closes | yes |

Consent state Google Tag Manager saw:

| Consent state | Google Tag Manager events |
| --- | --- |
| ad\_personalization granted, ad\_storage granted, ad\_user\_data granted, analytics\_storage granted | 1 (first: `page_view`) |

### What Google Tag Manager reported

Google Tag Manager recorded 3 events in container GTM-FIXTURE. Its tags ran 3 times, were blocked 1 time and failed 0 times. The page attempted 5 hits, of which 0 were sent to the vendor.

What Google Tag Manager decided for each tag of GTM-FIXTURE, by phase:

| Tag | Type | Before consent | After the choice | End of the visit |
| --- | --- | --- | --- | --- |
| GA4 - Configuration | `googtag` | ran 1 | none | ran 1 |
| Meta Pixel - PageView | `html` | blocked 1 | ran 1 | none |

Mismatches between Google Tag Manager's decisions and the hits:

- End of the visit, at the Google Tag Manager event `page_view` on https://shop.example.com/: the tag `Meta Pixel - PageView` ran, but the tool recorded no hit attempted for that event.

### Evidence

The evidence bundle is in the folder `accept`. Its manifest is `manifest.json`, 1318 bytes, SHA-256 `3814198d4a1862c8a2c7855e825e1b9f5c3600f8fc603d2859f79e37daf508e5`. The manifest lists every file below with the same size and hash, so a file changed since the run would no longer match.

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `before-consent.png` | 48213 | `37950daa46d07d9a98378a9bad2e5cabebd2afde20e70ac8a11f632837c263d6` |
| `before-consent.cookies.json` | 612 | `7522c182efafef3168d40a6de1a6748db49499bfca846cb034dfbf4adea5c1cc` |
| `after-consent.png` | 48213 | `ecfa90600ce082abd4e86a6bb54a9fdbebc0e27e9458091d10183fea17756576` |
| `after-consent.cookies.json` | 612 | `5cf34a36723d350041dd35d0313ab86d5b123504bc0604e6ab86138ae43668d9` |
| `end.png` | 48213 | `e944bf103dedde10bf04afecaa1c2a711be0637667f559a164064eb37c6e6840` |
| `end.cookies.json` | 612 | `a38836e8957fd0be4c5bcac1622355586f82272c0081a326f69015679d4fd062` |

Recordings left out of the bundle:

- `video/page-1.webm`: its declared length is 3 seconds but it holds 41 seconds of frames

## Consent declined (path decline)

> This run ended early, while the page loaded or the consent choice was being made (stage `afterLoad`). The statement below shows only what the run captured before that.

**Verdict: Incomplete, qualified by 1 warning below.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping, and set no tracking cookies.

- Report: `decline.report.json`
- Visit: 2026-12-17T15:54:43.000-06:00 to 2026-12-17T15:54:57.000-06:00
- Start page: https://shop.example.com/
- Scenario: home page
- Script that made the choice: `flows/consent/cookiebot-decline.mjs`
- Global Privacy Control signal: not sent
- Vendor hits: stopped inside the browser, so none reached a vendor

### Before consent

Hits attempted: 1 (1 Google Analytics 4).

> Warning: The run ended early: waitForConsentUpdate: no consent update within 10000 ms of the click. The evidence covers only the phases captured before that.

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |

Cookies present when the snapshot was taken at 2026-12-17T21:54:07.000Z, on https://shop.example.com/:

First-party cookies: none.

Third-party cookies: none.

Consent state Google Tag Manager saw:

| Consent state | Google Tag Manager events |
| --- | --- |
| ad\_personalization denied, ad\_storage denied, ad\_user\_data denied, analytics\_storage denied | 1 (first: `gtm.js`) |

### After the choice

This phase was not captured, because the run ended before it.

> Warning: The run ended early: waitForConsentUpdate: no consent update within 10000 ms of the click. The evidence covers only the phases captured before that.

### End of the visit

This phase was not captured, because the run ended before it.

> Warning: The run ended early: waitForConsentUpdate: no consent update within 10000 ms of the click. The evidence covers only the phases captured before that.

### After the run ended early

Hits attempted: 1 (1 Google Analytics 4).

> Warning: The run ended early: waitForConsentUpdate: no consent update within 10000 ms of the click. The evidence covers only the phases captured before that.

Everything in this part happened after the last phase the run captured, so no screenshot or cookie snapshot covers it.

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |

Consent state Google Tag Manager saw:

| Consent state | Google Tag Manager events |
| --- | --- |
| ad\_personalization denied, ad\_storage denied, ad\_user\_data denied, analytics\_storage denied | 1 (first: `scroll`) |

### What Google Tag Manager reported

Google Tag Manager recorded 2 events in container GTM-FIXTURE. Its tags ran 2 times, were blocked 1 time and failed 0 times. The page attempted 2 hits, of which 0 were sent to the vendor.

What Google Tag Manager decided for each tag of GTM-FIXTURE, by phase:

| Tag | Type | Before consent | After the choice | End of the visit | After the run ended early |
| --- | --- | --- | --- | --- | --- |
| GA4 - Configuration | `googtag` | ran 1 | none | none | ran 1 |
| Meta Pixel - PageView | `html` | blocked 1 | none | none | none |

Mismatches between Google Tag Manager's decisions and the hits: none.

Notes the tool recorded during the session:

- waitForConsentUpdate: no consent update within 10000 ms of the click

### Evidence

The evidence bundle is in the folder `decline`. Its manifest is `manifest.json`, 1318 bytes, SHA-256 `18a99f7ff9536c47f2a9001d63c14f55062ad86f9f294b4dbc4dbf18acf0a349`. The manifest lists every file below with the same size and hash, so a file changed since the run would no longer match.

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `before-consent.png` | 48213 | `412a9cdf49f9659cf5adaa81fd6819811c0fc79a99e37ae0aac0d20c86e0e488` |
| `before-consent.cookies.json` | 612 | `7e7aa3bf8ecbaa7e1c13ca5d10843cea0641fecedcee54fd5fde3586f1adf0a3` |
| `video/page-1.webm` | 1204331 | `bc3422fc41e7d85bc3c032e6f010caded2c27fa9ad4ee0755d17db92ac4199a6` |
