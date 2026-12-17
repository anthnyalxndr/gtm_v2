// A flow recorded on its own, with no consent handling, to compose with a consent driver.
export default async function (page, ctx) {
  await page.getByRole('button', { name: 'Call to action' }).click()
  await ctx.waitForEvent('cta_click')
}
