import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startFixtureSite, type FixtureSite } from './server'

let site: FixtureSite
beforeAll(async () => {
  site = await startFixtureSite('GTM-TEST123', 'GTM-OTHER99')
})
afterAll(() => site.close())

describe('fixture site', () => {
  it('serves the home page with the container id substituted', async () => {
    const html = await (await fetch(site.baseUrl + '/')).text()
    expect(html).toContain("'GTM-TEST123'")
    expect(html).not.toContain('__GTM_ID__')
    expect(html).toContain("event: 'pre_snippet'")
    expect(html).toContain('href="/page2.html"')
  })
  it('serves a page carrying two containers, each with its own id', async () => {
    const html = await (await fetch(site.baseUrl + '/two-containers.html')).text()
    expect(html).toContain("'GTM-TEST123'")
    expect(html).toContain("'GTM-OTHER99'")
    expect(html).not.toContain('__GTM_ID')
  })
  it('serves a Cookiebot-shaped banner page', async () => {
    const html = await (await fetch(site.baseUrl + '/cookiebot.html')).text()
    expect(html).toContain("'GTM-TEST123'")
    expect(html).toContain('id="CybotCookiebotDialog"')
    expect(html).toContain('id="CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll"')
    expect(html).toContain('id="CybotCookiebotDialogBodyButtonDecline"')
    expect(html).toMatch(/gtag\('consent', 'default'/)
    expect(html).toMatch(/gtag\('consent', 'update'/)
  })
  it('records the path and headers of every request it receives', async () => {
    const before = site.requests.length
    await fetch(site.baseUrl + '/page2.html?x=1', { headers: { 'Sec-GPC': '1' } })
    await fetch(site.baseUrl + '/nope.html')
    const seen = site.requests.slice(before)
    expect(seen.map((r) => r.path)).toEqual(['/page2.html', '/nope.html'])
    expect(seen.map((r) => r.headers['sec-gpc'])).toEqual(['1', undefined])
  })
  it('serves the second page and 404s for anything else', async () => {
    expect((await fetch(site.baseUrl + '/page2.html')).status).toBe(200)
    expect((await fetch(site.baseUrl + '/nope.html')).status).toBe(404)
  })
})
