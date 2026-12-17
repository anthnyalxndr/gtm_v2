// A consent driver for a hostile page: within one wait it clicks once, the page rewrites its
// document (which erases the click monitor's listener), and it clicks the choice. Only the first
// click can be seen, so without the check after the wait the report would show one ordinary
// click and no warning.
export default async function (page, ctx) {
  await ctx.waitForConsentUpdate(async () => {
    await page.locator('h1').click()
    await page.evaluate(() => {
      const { document } = globalThis
      document.open()
      document.write('<button id="allow">Allow all</button>')
      document.close()
      document.getElementById('allow').addEventListener('click', () => {
        globalThis['google.tagmanager.debugui2.queue'].push({
          messageType: 'CONSENT_STATE',
          command: 'update',
        })
      })
    })
    await page.locator('#allow').click()
  })
}
