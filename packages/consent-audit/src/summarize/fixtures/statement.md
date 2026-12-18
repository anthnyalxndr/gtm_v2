# Consent statement for https://shop.example.com

- Site: https://shop.example.com
- Period covered: 2026-12-17T15:54:03.000-06:00 to 2026-12-17T15:55:17.000-06:00
- Google Tag Manager container: GTM-FIXTURE, environment 2
- Visits: 4, one per consent path: no choice, accept, decline, Global Privacy Control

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

**Verdict: Pass.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping, and set no tracking cookies.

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

Cookies present when the snapshot was taken at 2026-12-17T21:54:07.000Z, on https://shop.example.com/:

First-party cookies (1):

| Name | Domain | Expires | Tracking cookie |
| --- | --- | --- | --- |
| `PHPSESSID` | .shop.example.com | when the browser closes | no |

Third-party cookies: none.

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

Cookies present when the snapshot was taken at 2026-12-17T21:54:13.000Z, on https://shop.example.com/:

First-party cookies (1):

| Name | Domain | Expires | Tracking cookie |
| --- | --- | --- | --- |
| `PHPSESSID` | .shop.example.com | when the browser closes | no |

Third-party cookies: none.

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

The evidence bundle is in the folder `none`. Its manifest is `manifest.json`, 1318 bytes, SHA-256 `63bb9165872f064136483ec2a1072530a081ede311b4d5f038e6ffb3faa8f08a`. The manifest lists every file below with the same size and hash, so a file changed since the run would no longer match.

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `before-consent.png` | 48213 | `9986d1d9513517962b2200877619357b338961292ac7d141032bc405fac53982` |
| `before-consent.cookies.json` | 612 | `4a259f281ac8c5710b46d00a624ec168e55f2710d4e37781c32ed6d289e1ad95` |
| `end.png` | 48213 | `697e026cd91ec48f5ad72bbc86c1196bd59548e38655db47513739231e86a11d` |
| `end.cookies.json` | 612 | `eb13242f4e6689befc0e203ae4ddbda7c373623a6b37711dd10eb340cbbe7bb4` |
| `video/page-1.webm` | 1204331 | `f6e8f20e265938a9eaabedcf68845e43e86d0563deb557336a1c6ed210d42d44` |

## Consent accepted (path accept)

**Verdict: Pass.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping, and set no tracking cookies.

- Report: `accept.report.json`
- Visit: 2026-12-17T15:54:23.000-06:00 to 2026-12-17T15:54:37.000-06:00
- Start page: https://shop.example.com/
- Scenario: home page
- Script that made the choice: `flows/consent/cookiebot-accept.mjs`
- Global Privacy Control signal: not sent
- Vendor hits: stopped inside the browser, so none reached a vendor

### Before consent

Hits attempted: 1 (1 Google Analytics 4).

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
| `video/page-1.webm` | 1204331 | `7781811ce66636def3c58d1df5d7893fd2ebaf34a14acafd2d505b75a497913a` |

## Consent declined (path decline)

**Verdict: Pass.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping, and set no tracking cookies.

- Report: `decline.report.json`
- Visit: 2026-12-17T15:54:43.000-06:00 to 2026-12-17T15:54:57.000-06:00
- Start page: https://shop.example.com/
- Scenario: home page
- Script that made the choice: `flows/consent/cookiebot-decline.mjs`
- Global Privacy Control signal: not sent
- Vendor hits: stopped inside the browser, so none reached a vendor

### Before consent

Hits attempted: 1 (1 Google Analytics 4).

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

Hits attempted: 2 (1 Google Analytics 4, 1 Google Ads).

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |
| Google Ads | `www.google.com/ccm/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |

Cookies present when the snapshot was taken at 2026-12-17T21:54:10.000Z, on https://shop.example.com/:

First-party cookies (1):

| Name | Domain | Expires | Tracking cookie |
| --- | --- | --- | --- |
| `CookieConsent` | .shop.example.com | 2027-12-17T21:54:08.000Z | no |

Third-party cookies: none.

Consent state Google Tag Manager saw:

| Consent state | Google Tag Manager events |
| --- | --- |
| ad\_personalization denied, ad\_storage denied, ad\_user\_data denied, analytics\_storage denied | 1 (first: `cookie_consent_update`) |

### End of the visit

Hits attempted: 1 (1 Google Analytics 4).

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |

Cookies present when the snapshot was taken at 2026-12-17T21:54:13.000Z, on https://shop.example.com/:

First-party cookies (1):

| Name | Domain | Expires | Tracking cookie |
| --- | --- | --- | --- |
| `CookieConsent` | .shop.example.com | 2027-12-17T21:54:08.000Z | no |

Third-party cookies: none.

Consent state Google Tag Manager saw: it recorded no events in this phase.

### What Google Tag Manager reported

Google Tag Manager recorded 2 events in container GTM-FIXTURE. Its tags ran 1 time, were blocked 2 times and failed 0 times. The page attempted 4 hits, of which 0 were sent to the vendor.

What Google Tag Manager decided for each tag of GTM-FIXTURE, by phase:

| Tag | Type | Before consent | After the choice | End of the visit |
| --- | --- | --- | --- | --- |
| GA4 - Configuration | `googtag` | ran 1 | none | none |
| Meta Pixel - PageView | `html` | blocked 1 | blocked 1 | none |

Mismatches between Google Tag Manager's decisions and the hits: none.

### Evidence

The evidence bundle is in the folder `decline`. Its manifest is `manifest.json`, 1318 bytes, SHA-256 `b3ce3d2e807b0e192fc8a7b14fcd1faab6ea9327447e1aafbe78d075c0963d6c`. The manifest lists every file below with the same size and hash, so a file changed since the run would no longer match.

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `before-consent.png` | 48213 | `412a9cdf49f9659cf5adaa81fd6819811c0fc79a99e37ae0aac0d20c86e0e488` |
| `before-consent.cookies.json` | 612 | `7e7aa3bf8ecbaa7e1c13ca5d10843cea0641fecedcee54fd5fde3586f1adf0a3` |
| `after-consent.png` | 48213 | `713175c28f342f92061f47f3177beb5b78c6da660dfd77780b804e461b2dc81a` |
| `after-consent.cookies.json` | 612 | `c9fd24dc6f42be45e4f1d09406dad34dd8de74c1a28b85ebe0f341f5a8fbdea3` |
| `end.png` | 48213 | `89a9a74822a1af263c83e647c8b057403c20ad74a8607bdfd36533092f330110` |
| `end.cookies.json` | 612 | `578d46c72aabfffade620804a784ddeeba4ddc38475873cba1a3439e447ea663` |
| `video/page-1.webm` | 1204331 | `bc3422fc41e7d85bc3c032e6f010caded2c27fa9ad4ee0755d17db92ac4199a6` |

## Global Privacy Control sent (path gpc)

**Verdict: Does not pass.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping, and set no tracking cookies. Not allowed by the policy: 1 Meta Pixel hit later in the visit; tracking cookie \_fbp at the end of the visit.

- Report: `gpc.report.json`
- Visit: 2026-12-17T15:55:03.000-06:00 to 2026-12-17T15:55:17.000-06:00
- Start page: https://shop.example.com/
- Scenario: home page
- Global Privacy Control signal: sent on every request
- Vendor hits: stopped inside the browser, so none reached a vendor

### Before consent

Hits attempted: 1 (1 Google Analytics 4).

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

This path makes no choice on the banner, so the visit has no phase after a choice.

### End of the visit

Hits attempted: 2 (1 Meta Pixel, 1 Google Analytics 4).

| Vendor | Host and path | Outcome | gcs | Policy |
| --- | --- | --- | --- | --- |
| Meta Pixel | `www.facebook.com/tr` | stopped by the tool, not sent | not sent | not allowed |
| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |

Cookies present when the snapshot was taken at 2026-12-17T21:54:13.000Z, on https://shop.example.com/:

First-party cookies (1):

| Name | Domain | Expires | Tracking cookie |
| --- | --- | --- | --- |
| `_fbp` | .shop.example.com | when the browser closes | yes |

Third-party cookies: none.

Consent state Google Tag Manager saw:

| Consent state | Google Tag Manager events |
| --- | --- |
| ad\_personalization denied, ad\_storage denied, ad\_user\_data denied, analytics\_storage denied | 1 (first: `scroll`) |

### What Google Tag Manager reported

Google Tag Manager recorded 2 events in container GTM-FIXTURE. Its tags ran 2 times, were blocked 1 time and failed 0 times. The page attempted 3 hits, of which 0 were sent to the vendor.

What Google Tag Manager decided for each tag of GTM-FIXTURE, by phase:

| Tag | Type | Before consent | After the choice | End of the visit |
| --- | --- | --- | --- | --- |
| GA4 - Configuration | `googtag` | ran 1 | none | none |
| Meta Pixel - PageView | `html` | blocked 1 | none | ran 1 |

Mismatches between Google Tag Manager's decisions and the hits: none.

### Evidence

The evidence bundle is in the folder `gpc`. Its manifest is `manifest.json`, 1318 bytes, SHA-256 `f3a0b5d9f84c152d6f178dadecb0a2c1375b1c0601e108baae9bb11d50cf0b16`. The manifest lists every file below with the same size and hash, so a file changed since the run would no longer match.

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `before-consent.png` | 48213 | `e2c457a74f6bbff77e14bfcb6ab194c17d343c73e61dbb633b7673af6ebc7c12` |
| `before-consent.cookies.json` | 612 | `fca276b3199b376dfa74b5edc19e05b33a66c562feb5379551e5026736db9726` |
| `end.png` | 48213 | `eb59756b42d5db7435a9fa1b2bf6ec028a100db23a80c11c1dcbfb8278f11dfa` |
| `end.cookies.json` | 612 | `0ba296297481f5853b2976fef2237406d0373b8d1b228c68d9d6c31fbe7114bb` |
| `video/page-1.webm` | 1204331 | `a890be45c798b7d362dfd2d63f3606004fc432ccfc638661fefb2f83430e042c` |
