// A consent driver during which a tag fires twice: before the banner click and after it.
export default async function (page, ctx) {
  const submit = async () => {
    const sent = page.waitForRequest(/\/g\/collect\?/)
    await page.evaluate(() =>
      globalThis.dataLayer.push({ event: 'form_submit', form_id: 'contact' }),
    )
    await sent
  }
  await submit()
  await ctx.waitForConsentUpdate(() =>
    page.locator('#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll').click(),
  )
  await submit()
}
