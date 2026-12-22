import { existsSync } from 'node:fs'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { debugQueueInitScript, newChannelNames, type EmittedItem } from '../src/session/debug-queue'
import { openRecordChannel } from '../src/session/record-channel'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

const enabled = existsSync(chromium.executablePath())

describe.skipIf(!enabled)('the record channel (needs Chromium from `pnpm browsers`)', () => {
  let site: FixtureSite
  let browser: Browser
  beforeAll(async () => {
    site = await startFixtureSite()
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser?.close()
    await site.close()
  })

  it('warns when a page pushed more than it could hold before the two halves met', async () => {
    const context = await browser.newContext()
    try {
      const page = await context.newPage()
      const names = newChannelNames()
      // Only the main-world half at first, so everything the page pushes waits.
      await page.addInitScript(debugQueueInitScript(names))
      await page.goto(`${site.baseUrl}/frame-records.html`)
      await page.evaluate(() => {
        const queue = (
          window as unknown as {
            'google.tagmanager.debugui2.queue': { push: (r: unknown) => void }
          }
        )['google.tagmanager.debugui2.queue']
        for (let i = 0; i < 10_005; i++) {
          queue.push({ messageType: 'EVENT_STARTED', key: { eventName: `flood_${i}` } })
        }
      })
      const items: EmittedItem[] = []
      const warnings: string[] = []
      const channel = await openRecordChannel(context, page, names, {
        item: (item) => items.push(item),
        warn: (message) => warnings.push(message),
      })
      expect(await channel.check()).toEqual([])
      // The page's own record and the first 9,999 of the flood fit. The last six were dropped.
      expect(items).toHaveLength(10_000)
      expect(items.at(-1)).toMatchObject({ value: { key: { eventName: 'flood_9998' } } })
      expect(warnings).toEqual([
        expect.stringContaining("came through a channel set up after that frame's own scripts ran"),
        `some debug records or dataLayer pushes in a frame of ${site.baseUrl} were dropped, because the page pushed more than the tool could hold while they waited to be handed off, or pushed them with almost no stack left`,
      ])
    } finally {
      await context.close()
    }
  }, 60_000)
})
