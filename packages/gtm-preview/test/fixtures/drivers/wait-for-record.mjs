export default async (page, ctx) => {
  const record = await ctx.waitForRecord(
    (r) => r.key?.eventName === 'timer_done',
    () => page.locator('#start-timer').click(),
  )
  const push = { event: 'driver_saw_record', eventId: record.key.eventId }
  await page.evaluate(`window.dataLayer.push(${JSON.stringify(push)})`)
}
