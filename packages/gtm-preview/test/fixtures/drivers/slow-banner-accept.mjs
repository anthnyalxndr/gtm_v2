// Opens the banner of slow-banner.html, then hands over to the Cookiebot driver we ship.
import accept from '../../../scenarios/flows/consent/cookiebot-accept.mjs'

export default async function (page, ctx) {
  await page.evaluate(() => globalThis.openBanner())
  await accept(page, ctx)
}
