// A consent driver for a page with no working container. It sends a vendor-shaped request before
// the choice and one after it, and the click itself pushes the record GTM's debug build would.
export default async function (page, ctx) {
  const ping = (name) =>
    page.evaluate(async (name) => {
      const url = `https://www.google-analytics.com/g/collect?v=2&tid=G-FIXTURE&en=${name}`
      await globalThis.fetch(url, { mode: 'no-cors' }).catch(() => {})
    }, name)
  await ping('before_click')
  await ctx.waitForConsentUpdate(() =>
    page.evaluate(() => {
      globalThis.setTimeout(() => {
        const queue = globalThis['google.tagmanager.debugui2.queue']
        queue.push({ messageType: 'CONSENT_STATE', command: 'update' })
      }, 50)
    }),
  )
  await ping('after_click')
}
