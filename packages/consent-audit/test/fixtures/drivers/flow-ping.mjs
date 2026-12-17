// A flow that sends one vendor-shaped request, for runs against a page with no container.
export default async function (page) {
  await page.evaluate(async () => {
    const url = 'https://www.google-analytics.com/g/collect?v=2&tid=G-FIXTURE&en=flow'
    await globalThis.fetch(url, { mode: 'no-cors' }).catch(() => {})
  })
}
