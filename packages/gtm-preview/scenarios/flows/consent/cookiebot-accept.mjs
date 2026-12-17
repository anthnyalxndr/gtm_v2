// Clicks "Allow all" on a Cookiebot banner. Recorded with `gtm-preview record` against
// test/fixtures/site/cookiebot.html, then edited in two places:
// - The recorder wrote getByRole('button', { name: 'Allow all' }). The label depends on the
//   site's language and banner settings; the element id is Cookiebot's own.
// - The wait was added, so the flow starts only once GTM has recorded the choice.
export default async function (page, ctx) {
  await page.locator('#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll').click()
  await ctx.waitForConsentUpdate()
}
