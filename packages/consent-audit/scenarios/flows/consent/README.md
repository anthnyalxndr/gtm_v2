# Consent drivers

A consent driver clicks a site's own consent banner for `consent-audit run --path accept` or
`--path decline`. It is a module whose default export is `async (page, ctx) => {}`, the same
shape as a gtm-preview flow driver. It runs after the start URL loads and the `before-consent`
evidence is captured, and before the scenario's steps or flow driver. Drivers are executed code,
so only run ones you trust.

The two here click a Cookiebot banner by the element ids Cookiebot uses:

- `cookiebot-accept.mjs` clicks "Allow all" (`#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll`)
- `cookiebot-decline.mjs` clicks "Deny" (`#CybotCookiebotDialogBodyButtonDecline`)

## Writing one

1. Record the click. Open the site with `gtm-preview record` (or `npx playwright codegen`) and
   click the banner's button. Keep only the line that clicks it.
2. Find the button by something the site does not translate. The recorder writes
   `getByRole('button', { name: 'Allow all' })`, and that label changes with the site's language
   and banner settings. Prefer the consent platform's own element id.
3. Wait for the button, then make the click through `ctx.waitForConsentUpdate`:

   ```js
   export default async function (page, ctx) {
     const button = page.locator('#the-banner-button')
     await button.waitFor()
     await ctx.waitForConsentUpdate(() => button.click())
   }
   ```

   `waitForConsentUpdate(click, { timeoutMs })` starts the click and resolves once GTM has
   recorded the Consent Mode update it caused. Many banners store the choice first and update
   Consent Mode a moment later, so without the wait the steps would start under the old state.
   An update the page pushed while loading does not count. The default timeout is 10 seconds.

4. Make every click through the page, not through `element.click()` in `page.evaluate`. The run
   decides when the choice was made from the clicks the page receives while
   `waitForConsentUpdate` waits. An ordinary click (Playwright's, or a key press) is the one it
   trusts. A script's click counts only when there is no ordinary one, and anything other than a
   single ordinary click adds a warning to the report.

5. Put only the choice click inside `waitForConsentUpdate`. If the banner needs two clicks (open
   the settings, then save), make the first before the wait. Two clicks in one wait give a warning
   that the tool cannot tell which was the choice. The tool also counts presses of the pointer,
   since some banners take the choice when the button is pressed and remove it before a click
   happens. A press with no click after it is then taken as the choice and also gives that
   warning.

`ctx` also has everything a gtm-preview flow driver gets: `ctx.waitForEvent(name)`,
`ctx.waitForRecord(predicate, action)` and `ctx.log(line)`.

Check a new driver against a page you control before using it on a site. The fixture page
`test/fixtures/site/cookiebot.html` has a Cookiebot-shaped banner whose update is delayed, as
Cookiebot's is; copy it and change the ids to match another platform.
