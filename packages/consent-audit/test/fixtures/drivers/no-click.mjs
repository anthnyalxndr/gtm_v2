// A consent driver that waits for an update it causes without any click, as a banner that
// closes on mousedown would. The page here pushes the update itself.
export default async function (page, ctx) {
  await ctx.waitForConsentUpdate(() =>
    page.evaluate(() =>
      globalThis['google.tagmanager.debugui2.queue'].push({
        messageType: 'CONSENT_STATE',
        command: 'update',
      }),
    ),
  )
}
