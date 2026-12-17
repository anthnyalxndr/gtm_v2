import { isIP } from 'node:net'
import type { Browser } from 'playwright'

/**
 * The registrable domain of a host: `example.co.uk` for `www.example.co.uk`. Chromium carries
 * the Public Suffix List and refuses a cookie set on a public suffix, so the shortest parent
 * domain that accepts a cookie is the answer. Asking the browser keeps the verdict identical to
 * the one it applied to the cookies being judged. The question is asked in a throwaway context
 * where every request is answered locally, so nothing reaches the host.
 */
export async function registrableDomain(browser: Browser, host: string): Promise<string> {
  if (isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.')) return host
  const context = await browser.newContext()
  try {
    await context.route('**/*', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
    )
    const page = await context.newPage()
    await page.goto(`https://${host}/`)
    return await page.evaluate(() => {
      const labels = location.hostname.split('.')
      for (let i = labels.length - 1; i > 0; i--) {
        const candidate = labels.slice(i).join('.')
        document.cookie = `probe=1; domain=${candidate}`
        if (document.cookie.includes('probe=1')) return candidate
      }
      return location.hostname
    })
  } finally {
    await context.close()
  }
}
