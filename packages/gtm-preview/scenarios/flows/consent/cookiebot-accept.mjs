// Clicks "Allow all" on a Cookiebot banner. Recorded with `gtm-preview record` against
// test/fixtures/site/cookiebot.html, then edited in two places:
// - The recorder wrote getByRole('button', { name: 'Allow all' }). The label depends on the
//   site's language and banner settings; the element id is Cookiebot's own.
// - The waits were added, so the flow starts only once GTM has recorded this click's choice.
export default async function (page, ctx) {
  const button = page.locator('#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll')
  await button.waitFor()
  await ctx.waitForConsentUpdate(() => button.click())
}
