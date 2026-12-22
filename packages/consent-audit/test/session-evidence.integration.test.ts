import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BUSY_FRAME_WARNING, BUSY_WARNING, MONITOR_LOST_WARNING } from '../src/phases'
import {
  startMonitor,
  startSessionEvidence,
  type SessionEvidenceRecorder,
} from '../src/session-evidence'
import type { EvidenceManifest } from '../src/types'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'
import { silenceCdp } from './silent-cdp'

// No secret is needed, so these run wherever `pnpm browsers` has been run. CI has no Chromium.
const enabled = existsSync(chromium.executablePath())

describe.skipIf(!enabled)('session evidence (needs Chromium from `pnpm browsers`)', () => {
  let site: FixtureSite
  beforeAll(async () => {
    site = await startFixtureSite()
  })
  afterAll(() => site.close())

  let dir: string
  let browser: Browser
  let evidence: SessionEvidenceRecorder
  let context: BrowserContext
  let page: Page
  const open = async () => {
    evidence = await startSessionEvidence({ dir, label: 'fixture' })
    context = await browser.newContext(evidence.contextOptions)
    await evidence.attach(context)
    // The fixture page asks for Google's hosts; nothing but the fixture server may be reached.
    await context.route(
      (url) => url.origin !== site.baseUrl,
      (route) => route.abort(),
    )
    page = await context.newPage()
    // gtm-preview makes several calls between newPage and its first goto, which gives the click
    // monitor time to be set up. Waiting for it here does the same.
    await evidence.monitorLive(page)
    await page.goto(site.baseUrl + '/')
  }
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'consent-audit-session-evidence-'))
    browser = await chromium.launch()
    await open()
  })
  // Bundles of the tests that open a recorder of their own.
  const extra: string[] = []
  const scratch = async () => {
    extra.push(await mkdtemp(join(tmpdir(), 'consent-audit-extra-')))
    return extra.at(-1)!
  }
  afterEach(async () => {
    await browser.close()
    await Promise.all([dir, ...extra.splice(0)].map((d) => rm(d, { recursive: true, force: true })))
  })

  const readManifest = async () =>
    JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as EvidenceManifest
  /** Not page.setContent: it reopens the document, which removes the listener that sees clicks. */
  const setBody = (html: string) =>
    page.evaluate((html) => void (document.body.innerHTML = html), html)
  const silent = () => {}
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

  it('returns the files of the manifest and the cookie jar as it stood at each phase', async () => {
    const setCookie = (name: string) =>
      context.addCookies([{ name, value: 'v', url: site.baseUrl }])
    await setCookie('first')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(() => page.click('#cta'))
    await setCookie('second')
    await evidence.capture('after-consent', page)
    await setCookie('third')
    await evidence.capture('end', page)
    const result = await evidence.finish()
    const { warnings } = result

    const manifest = await readManifest()
    const body = await readFile(join(dir, 'manifest.json'))
    expect(result.manifest).toEqual({
      path: 'manifest.json',
      bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
    })
    expect(result.files).toEqual(manifest.files)
    expect(result.omitted).toEqual([])
    expect(warnings).toEqual([])
    const kinds = result.files.map((f) => f.path.replace(/^\d{8}T\d{6}\.\d{3}Z-/, ''))
    expect(kinds.filter((k) => !k.endsWith('.webm')).sort()).toEqual([
      'after-consent.cookies.json',
      'after-consent.png',
      'before-consent.cookies.json',
      'before-consent.png',
      'end.cookies.json',
      'end.png',
    ])
    expect(kinds.filter((k) => k.endsWith('.webm'))).toHaveLength(1)
    const names = (phase: 'before-consent' | 'after-consent' | 'end') =>
      result.cookies[phase]?.cookies.map((c) => c.name)
    expect(names('before-consent')).toEqual(['first'])
    expect(names('after-consent')).toEqual(['first', 'second'])
    expect(names('end')).toEqual(['first', 'second', 'third'])
  })

  it('ends before-consent at the last click the page received during the wait', async () => {
    await evidence.capture('before-consent', page)
    await page.click('#cta')
    let between = 0
    let landed = 0
    await evidence.watchChoice(async () => {
      // A first click that opens the banner's settings, then the one that makes the choice.
      await page.click('#cta')
      await tick()
      between = Date.now()
      await tick()
      await page.click('#cta')
      await tick()
      landed = Date.now()
      await tick()
    })
    await page.click('#cta')
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const captured = Date.now()
    await evidence.capture('end', page)

    const { phases, warnings } = await evidence.finish()
    // Several clicks leave open which of them was the choice, so the reader is told.
    expect(warnings).toEqual([
      expect.stringMatching(/2 clicks.*\(2 ordinary, 0 made by a script\)/),
    ])
    expect(phases.map((w) => w.phase)).toEqual(['before-consent', 'after-consent', 'end'])
    expect(phases[0]!.until).toBeGreaterThan(between)
    expect(phases[0]!.until).toBeLessThanOrEqual(landed)
    expect(phases[1]!.until).toBeGreaterThan(landed)
    expect(phases[1]!.until).toBeLessThanOrEqual(captured)
    expect(phases[2]).toEqual({ phase: 'end' })
  })

  it('counts the click of a wait that failed, since the page received it', async () => {
    // A driver that clicks, sees no consent update in time, and tries again. The first click
    // happened, so it is one of the candidates. PR 90 dropped it; this package keeps it.
    await evidence.capture('before-consent', page)
    let between = 0
    let landed = 0
    const failed = evidence.watchChoice(async () => {
      await page.click('#cta')
      await tick()
      throw new Error('GTM recorded no consent update within 1ms of the click')
    })
    await expect(failed).rejects.toThrow(/no consent update/)
    await tick()
    between = Date.now()
    await tick()
    await evidence.watchChoice(async () => {
      await page.click('#cta')
      await tick()
      landed = Date.now()
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)

    const { phases, warnings } = await evidence.finish()
    expect(warnings).toEqual([
      expect.stringMatching(/2 clicks.*\(2 ordinary, 0 made by a script\)/),
    ])
    // The boundary is still the last click, the one of the wait that succeeded.
    expect(phases[0]!.until).toBeGreaterThan(between)
    expect(phases[0]!.until).toBeLessThanOrEqual(landed)
  })

  it('sees a choice a banner takes on pointerdown, though no click follows', async () => {
    // Some banners record the choice when the pointer goes down and remove the button, so no
    // click event ever fires. With an earlier click in the same wait, that click alone would pass
    // for the choice, about a second early, with no warning.
    await setBody(
      '<button id="settings">Settings</button><button id="allow">Allow</button>' +
        '<script></script>',
    )
    await page.evaluate(() => {
      const allow = document.getElementById('allow')!
      allow.addEventListener('pointerdown', () => allow.remove())
    })
    await evidence.capture('before-consent', page)
    let between = 0
    let pressed = 0
    await evidence.watchChoice(async () => {
      await page.click('#settings')
      await tick()
      between = Date.now()
      await new Promise((resolve) => setTimeout(resolve, 300))
      await page.click('#allow')
      await tick()
      pressed = Date.now()
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(warnings).toEqual([
      expect.stringMatching(
        /2 presses or clicks .*\(1 ordinary click, 1 press of the pointer with no click after it, 0 clicks made by a script\) and cannot tell for certain/,
      ),
    ])
    // The boundary is the press, the last thing the visitor did.
    expect(phases[0]!.until).toBeGreaterThan(between + 250)
    expect(phases[0]!.until).toBeLessThanOrEqual(pressed)
  })

  it('takes a banner that acts on pointerdown alone for the choice, with no warning', async () => {
    await setBody('<button id="allow">Allow</button><script></script>')
    await page.evaluate(() => {
      const allow = document.getElementById('allow')!
      allow.addEventListener('pointerdown', () => allow.remove())
    })
    await evidence.capture('before-consent', page)
    let pressed = 0
    await evidence.watchChoice(async () => {
      const before = Date.now()
      await page.click('#allow')
      await tick()
      pressed = before
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(warnings).toEqual([])
    expect(phases[0]!.until).toBeGreaterThanOrEqual(pressed)
  })

  it('does not let a key press after a pointerdown choice pass for its click', async () => {
    // The banner takes the choice on the press and removes its button. A later Enter on another
    // button makes a trusted click with no press before it, which must not count as that press's
    // click: the wait holds two acts, so the report warns.
    await setBody('<button id="allow">Allow</button><button id="other">Other</button>')
    await page.evaluate(() => {
      const allow = document.getElementById('allow')!
      allow.addEventListener('pointerdown', () => allow.remove())
    })
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#allow')
      await new Promise((resolve) => setTimeout(resolve, 300))
      await page.press('#other', 'Enter')
      await tick()
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([
      expect.stringMatching(
        /saw 2 presses or clicks .*\(1 ordinary click, 1 press of the pointer with no click after it, 0 clicks made by a script\)/,
      ),
    ])
  })

  it('does not count a press of another mouse button as a choice', async () => {
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#cta', { button: 'right' })
      await page.click('#cta', { button: 'middle' })
      await page.click('#cta')
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([])
  })

  it('does not take a click the page makes itself after the choice for the choice', async () => {
    await evidence.capture('before-consent', page)
    let landed = 0
    await evidence.watchChoice(async () => {
      await page.click('#cta')
      await tick()
      landed = Date.now()
      await tick()
      await page.evaluate(() => document.querySelector<HTMLElement>('#cta')!.click())
      await tick()
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(phases[0]!.until).toBeLessThanOrEqual(landed)
    expect(warnings).toEqual([
      expect.stringMatching(/2 clicks.*\(1 ordinary, 1 made by a script\)/),
    ])
  })

  it('takes a scripted click for the choice when the driver made no other', async () => {
    await evidence.capture('before-consent', page)
    let landed = 0
    await evidence.watchChoice(async () => {
      await page.evaluate(() => document.querySelector<HTMLElement>('#cta')!.click())
      await tick()
      landed = Date.now()
      await tick()
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(phases[0]!.until).toBeLessThanOrEqual(landed)
    expect(warnings).toEqual([
      expect.stringMatching(/1 click .*\(0 ordinary, 1 made by a script\)/),
    ])
  })

  it('warns of nothing when the only click was an ordinary one', async () => {
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(() => page.click('#cta'))
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([])
  })

  // A click on a label makes the browser click the label's control as well, so the page receives
  // two trusted clicks with detail 1 for one act of the visitor.
  const labels = [
    { label: '#wrapped-text', control: '#statistics', what: 'a label that wraps a checkbox' },
    { label: '#radio-label', control: '#marketing-off', what: 'a label for a radio' },
    { label: '#shadow-label', control: '#shadow-box', what: 'a label in a shadow root' },
  ]
  const pageClicks = () => page.evaluate(() => (window as unknown as { clicks: string[] }).clicks)

  it.each(labels)('counts one click on $what as one act, with no warning', async (c) => {
    await page.goto(site.baseUrl + '/labels.html')
    await evidence.capture('before-consent', page)
    let landed = 0
    await evidence.watchChoice(async () => {
      const before = Date.now()
      await page.click(c.label)
      await tick()
      landed = before
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    // The page received the label's click and the copy on its control, and the control changed.
    expect(await pageClicks()).toHaveLength(2)
    expect((await pageClicks())[1]).toBe(c.control.slice(1))
    expect(await page.isChecked(c.control)).toBe(true)
    const { phases, warnings } = await evidence.finish()
    expect(warnings).toEqual([])
    expect(phases[0]!.until).toBeGreaterThanOrEqual(landed)
  })

  it.each(labels)('still counts a second, real click after one on $what', async (c) => {
    await page.goto(site.baseUrl + '/labels.html')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click(c.label)
      await tick()
      await page.click(c.control)
      await tick()
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect(await pageClicks()).toHaveLength(3)
    expect((await evidence.finish()).warnings).toEqual([
      expect.stringMatching(
        /^evidence: The tool saw 2 clicks while the consent choice was being made \(2 ordinary, 0 made by a script\) and cannot tell for certain which click/,
      ),
    ])
  })

  it('counts two clicks on the same label as two acts', async () => {
    await page.goto(site.baseUrl + '/labels.html')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#radio-label')
      await new Promise((resolve) => setTimeout(resolve, 600))
      await page.click('#radio-label')
      await tick()
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect(await pageClicks()).toHaveLength(4)
    expect((await evidence.finish()).warnings).toEqual([
      expect.stringMatching(/saw 2 clicks .*\(2 ordinary, 0 made by a script\)/),
    ])
  })

  it('still reports a click on a form whose inputs replace its DOM methods', async () => {
    // `form.closest` is the input named "closest" here, even in the monitor's world. Looking for a
    // label must not throw and lose the click. The press alone would read as one act with no
    // warning, so this asks the monitor itself what it reported.
    const own = await browser.newContext()
    const target = await own.newPage()
    const seen: string[] = []
    await startMonitor(await own.newCDPSession(target), {
      click: (trusted, _doc, kind) => void seen.push(kind ?? (trusted ? 'trusted' : 'scripted')),
      lost() {},
    })
    await target.goto(site.baseUrl + '/labels.html')
    // The mouse, not page.click: Playwright's own check of the target calls `closest` too.
    const box = (await target.locator('#clobbered').boundingBox())!
    await target.mouse.click(box.x + 4, box.y + 4)
    await expect.poll(() => seen).toEqual(['pointerdown', 'trusted'])
    expect(await target.evaluate(() => (window as unknown as { clicks: string[] }).clicks)).toEqual(
      ['clobbered'],
    )
    await own.close()
  })

  it('counts a script that clicks a label once as one scripted click', async () => {
    await page.goto(site.baseUrl + '/labels.html')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.evaluate(() => document.querySelector<HTMLElement>('#radio-label')!.click())
      await tick()
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect(await pageClicks()).toHaveLength(2)
    expect((await evidence.finish()).warnings).toEqual([
      expect.stringMatching(/saw 1 click .*\(0 ordinary, 1 made by a script\)/),
    ])
  })

  it('warns when an ordinary click opens the settings and a scripted one makes the choice', async () => {
    await setBody('<button id="settings">Settings</button><button id="allow">Allow</button>')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#settings')
      await tick()
      await page.locator('#allow').dispatchEvent('click')
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { warnings } = await evidence.finish()
    expect(warnings).toEqual([expect.stringMatching(/\(1 ordinary, 1 made by a script\)/)])
    expect(warnings[0]).toMatch(/wrong phase, in either direction/)
  })

  it('warns when the page clicks something and the choice itself fires no click', async () => {
    await setBody('<a id="other" href="#x">Other</a><button id="allow">Allow</button>')
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.evaluate(() => {
        const allow = document.querySelector<HTMLElement>('#allow')!
        // A banner that closes on mousedown: the button is gone before a click can happen.
        allow.addEventListener('mousedown', () => allow.remove())
        document.querySelector<HTMLElement>('#other')!.click()
      })
      await tick()
      await page.click('#allow')
      expect(await page.locator('#allow').count()).toBe(0)
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([
      // The press on the button is seen, so the report counts it and the boundary is there.
      expect.stringMatching(
        /2 presses or clicks .*\(0 ordinary clicks, 1 press of the pointer with no click after it, 1 click made by a script\).*wrong phase/,
      ),
    ])
  })

  it('writes its warnings without the names of our functions', async () => {
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#cta')
      await page.click('#cta')
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings.join()).not.toMatch(/ctx\.|waitForConsentUpdate/)
  })

  it('ends before-consent where the consent driver ended, with a warning, when it saw no click', async () => {
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(tick)
    const ended = Date.now()
    evidence.consentDriverDone()
    await tick()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(phases[0]!.until).toBeGreaterThanOrEqual(ended)
    expect(phases[0]!.until).toBeLessThan(phases[1]!.until!)
    expect(warnings).toEqual([expect.stringMatching(/saw no click/)])
  })

  it('cannot be fooled by a page that forges a click or hides the real one', async () => {
    await evidence.capture('before-consent', page)
    let landed = 0
    await evidence.watchChoice(async () => {
      // A hostile page looks for the reporting function, calls it as if a trusted click had
      // happened, then replaces it so the real click would go unreported.
      const found = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>
        const names = Object.getOwnPropertyNames(window).filter(
          (n) => /consent|click/i.test(n) && !n.startsWith('on'),
        )
        for (const name of names) {
          if (typeof w[name] === 'function') (w[name] as (t: boolean) => void)(true)
          w[name] = () => {}
        }
        return names
      })
      expect(found).toEqual([])
      await tick()
      await page.click('#cta')
      await tick()
      landed = Date.now()
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(warnings).toEqual([])
    expect(phases[0]!.until).toBeLessThanOrEqual(landed)
    expect(phases[0]!.until).toBeGreaterThan(landed - 1000)
  })

  it("cannot be fooled through Playwright's binding controller either", async () => {
    // The attack from the review of PR 96. Playwright defines a controller in every frame of the
    // main world; its map names every binding exposed to the page, and its callBinding is looked
    // up at call time. A page that forges a click through it, then stops the real one, would get
    // exactly one trusted click, no warning, and the boundary where it chose.
    await evidence.capture('before-consent', page)
    let landed = 0
    let forgedAt = 0
    await evidence.watchChoice(async () => {
      const forged = await page.evaluate(() => {
        const g = globalThis as unknown as Record<string, unknown>
        const controller = g.__playwright__binding__controller__ as
          | {
              _bindings?: Map<string, unknown>
              callBinding: (name: string, ...args: unknown[]) => unknown
            }
          | undefined
        const names = [...(controller?._bindings?.keys() ?? [])].filter((n) =>
          /consent|click/i.test(n),
        )
        for (const name of names) void controller!.callBinding(name, true)
        if (controller) controller.callBinding = () => new Promise(() => {})
        g.__playwright__binding__ = () => new Promise(() => {})
        return names
      })
      forgedAt = Date.now()
      expect(forged).toEqual([])
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await page.click('#cta')
      await tick()
      landed = Date.now()
    })
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    const { phases, warnings } = await evidence.finish()
    expect(warnings).toEqual([])
    expect(phases[0]!.until).toBeGreaterThan(forgedAt + 1000)
    expect(phases[0]!.until).toBeLessThanOrEqual(landed)
  })

  it('sees a click inside a frame, where many banners live', async () => {
    // Not setContent: it rewrites the document with document.open(), which the monitor reports.
    await setBody('<iframe srcdoc="<button>Allow</button>"></iframe>')
    await page.frameLocator('iframe').getByRole('button').waitFor()
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(() => page.frameLocator('iframe').getByRole('button').click())
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([])
  })

  /** A page with a frame from another site: localhost and 127.0.0.1 are different sites. */
  const crossOriginFrame = async (ctx: BrowserContext, target: Page) => {
    const other = site.baseUrl.replace('127.0.0.1', 'localhost')
    await ctx.route(
      (url) => url.origin !== site.baseUrl && url.origin !== other,
      (route) => route.abort(),
    )
    await target.goto(site.baseUrl + '/')
    await target.evaluate(
      (src) => void (document.body.innerHTML = `<iframe src="${src}"></iframe>`),
      other + '/cookiebot.html',
    )
    const frame = target.frameLocator('iframe')
    await frame.locator('#cta').waitFor()
    const child = target.frames().find((f) => f.url().startsWith(other))!
    // Whether Chromium gave the frame a process, and so a CDP session, of its own.
    const isolated = await ctx.newCDPSession(child).then(
      async (s) => (await s.detach(), true),
      () => false,
    )
    return { frame, isolated }
  }

  it('sees a click inside a cross-origin frame in the page process (headless default)', async () => {
    const recorder = await startSessionEvidence({ dir: await scratch(), label: 'cross-origin' })
    const other = await browser.newContext(recorder.contextOptions)
    await recorder.attach(other)
    const target = await other.newPage()
    const { frame, isolated } = await crossOriginFrame(other, target)
    expect(isolated).toBe(false)
    await recorder.capture('before-consent', target)
    await recorder.watchChoice(() => frame.locator('#cta').click())
    recorder.consentDriverDone()
    await recorder.capture('after-consent', target)
    expect((await recorder.finish()).warnings).toEqual([])
  })

  it('sees a click inside a cross-origin frame that runs in its own process', async () => {
    // A headed run isolates sites; --site-per-process does the same headless.
    const isolating = await chromium.launch({ args: ['--site-per-process'] })
    try {
      const recorder = await startSessionEvidence({
        dir: await scratch(),
        label: 'out-of-process frame',
      })
      const ctx = await isolating.newContext(recorder.contextOptions)
      await recorder.attach(ctx)
      const target = await ctx.newPage()
      const { frame, isolated } = await crossOriginFrame(ctx, target)
      expect(isolated).toBe(true)
      await recorder.capture('before-consent', target)
      await recorder.watchChoice(() => frame.locator('#cta').click())
      recorder.consentDriverDone()
      await recorder.capture('after-consent', target)
      // Exactly one click: the frame is watched once, though it attached and navigated.
      expect((await recorder.finish()).warnings).toEqual([])
    } finally {
      await isolating.close()
    }
  })

  it('knows the click monitor runs in the page, before and after a navigation', async () => {
    expect(await evidence.monitorLive(page)).toBe('live')
    await page.goto(site.baseUrl + '/page2.html')
    expect(await evidence.monitorLive(page)).toBe('live')
  })

  const rewrite = () =>
    page.evaluate(() => {
      document.open()
      document.write('<button id="cta">Call to action</button>')
      document.close()
    })

  it('knows the click monitor is gone once the page rewrites its document', async () => {
    expect(await evidence.monitorLive(page)).toBe('live')
    // No new document, so the monitor's globals survive, but its listener does not.
    await rewrite()
    expect(await evidence.monitorLive(page)).toBe('missing')
  })

  it('asks the monitor whether it listens without the page seeing an event', async () => {
    await page.evaluate(() => {
      const g = globalThis as unknown as { seen: string[] }
      g.seen = []
      for (const type of ['click', 'consent-audit-probe']) {
        addEventListener(type, (e) => g.seen.push(e.type), true)
        document.addEventListener(type, (e) => g.seen.push(e.type), true)
      }
    })
    for (let i = 0; i < 3; i++) expect(await evidence.monitorLive(page)).toBe('live')
    expect(await page.evaluate(() => (globalThis as unknown as { seen: string[] }).seen)).toEqual(
      [],
    )
    await evidence.capture('before-consent', page)
    await evidence.capture('end', page)
    expect((await evidence.finish()).warnings).toEqual([])
  })

  it('warns when the page erases the monitor between two clicks of one wait', async () => {
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#cta')
      await rewrite()
      await page.click('#cta')
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    // The monitor put its listener back at once, so both clicks were seen, and the reader is told
    // the page interfered. Without that, the first click alone would pass for the choice.
    expect((await evidence.finish()).warnings).toEqual([
      MONITOR_LOST_WARNING,
      expect.stringMatching(/2 clicks.*\(2 ordinary, 0 made by a script\)/),
    ])
  })

  it('warns when the page erases the monitor and then navigates to a fresh one', async () => {
    // The new document's monitor is live when the wait ends, so only the report of the loss,
    // sent when it happened, can tell.
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#cta')
      await rewrite()
      await page.click('#cta')
      await page.goto(site.baseUrl + '/page2.html')
    }, page)
    expect(await evidence.monitorLive(page)).toBe('live')
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toContain(MONITOR_LOST_WARNING)
  })

  it('warns when the page erases the monitor in a frame, though the main frame is fine', async () => {
    await setBody('<iframe srcdoc="<button>Allow</button>"></iframe>')
    const frame = page.frameLocator('iframe')
    await frame.getByRole('button').waitFor()
    const child = page.frames()[1]!
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await child.evaluate(() => {
        document.open()
        document.write('<button>Allow</button>')
        document.close()
      })
      await frame.getByRole('button').click()
    }, page)
    expect(await evidence.monitorLive(page)).toBe('live')
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    // The frame's monitor put its listener back at once, so the click was still seen.
    expect((await evidence.finish()).warnings).toEqual([MONITOR_LOST_WARNING])
  })

  it('does not blame the page for an ad that fills a friendly iframe while loading', async () => {
    // Writing into a new iframe's initial about:blank erases that frame's monitor. Ad tags do it
    // on many pages, so it says nothing about the choice, which here is made in the main frame.
    await page.goto(site.baseUrl + '/friendly-iframe.html')
    await page.frameLocator('iframe').locator('#ad').waitFor()
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(() => page.click('#cta'), page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([])
  })

  it('warns when a click of the wait lands in a friendly iframe the page rewrote', async () => {
    // The same rewrite, but the choice is made in that frame, so a click there could be hidden.
    await page.goto(site.baseUrl + '/friendly-iframe.html')
    const frame = page.frameLocator('iframe')
    await frame.locator('#ad').waitFor()
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(() => frame.locator('#ad').click(), page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([MONITOR_LOST_WARNING])
  })

  it('does not hang when the browser never answers about a friendly iframe', async () => {
    // A paused or busy frame may never answer the question about its listeners. The wait must
    // still end, count the loss, and say why it did.
    const ownDir = await scratch()
    const own = await startSessionEvidence({ dir: ownDir, label: 'silent' })
    const ctx = await browser.newContext(own.contextOptions)
    silenceCdp(ctx, 'DOMDebugger.getEventListeners')
    await own.attach(ctx)
    await ctx.route(
      (url) => url.origin !== site.baseUrl,
      (route) => route.abort(),
    )
    const p = await ctx.newPage()
    await own.monitorLive(p)
    await p.goto(site.baseUrl + '/friendly-iframe.html')
    await p.frameLocator('iframe').locator('#ad').waitFor()
    await own.capture('before-consent', p)
    const started = Date.now()
    await own.watchChoice(() => p.click('#cta'), p)
    expect(Date.now() - started).toBeLessThan(10_000)
    own.consentDriverDone()
    await own.capture('after-consent', p)
    // Only the time-out stands against the monitor, so the report says the page was busy, not
    // that it interfered.
    expect((await own.finish()).warnings).toEqual([BUSY_FRAME_WARNING])
  }, 30_000)

  it('counts the monitor as lost when the browser never says after a wait whether it runs', async () => {
    const own = await startSessionEvidence({ dir: await scratch(), label: 'silent' })
    const ctx = await browser.newContext(own.contextOptions)
    let silent = false
    silenceCdp(ctx, 'Runtime.evaluate', () => silent)
    await own.attach(ctx)
    await ctx.route(
      (url) => url.origin !== site.baseUrl,
      (route) => route.abort(),
    )
    const p = await ctx.newPage()
    await own.monitorLive(p)
    await p.goto(site.baseUrl + '/')
    expect(await own.monitorLive(p)).toBe('live')
    await own.capture('before-consent', p)
    const started = Date.now()
    await own.watchChoice(async () => {
      await p.click('#cta')
      silent = true
    }, p)
    expect(Date.now() - started).toBeLessThan(15_000)
    own.consentDriverDone()
    await own.capture('after-consent', p)
    expect((await own.finish()).warnings).toEqual([BUSY_WARNING])
  }, 30_000)

  it('treats a friendly iframe that later loads a real URL like any other frame', async () => {
    // The exception follows the document, not the frame: the frame keeps its id when it
    // navigates, but its new document has a monitor of its own that nothing erased.
    await page.goto(site.baseUrl + '/friendly-iframe.html')
    await page.frameLocator('iframe').locator('#ad').waitFor()
    const child = page.frames()[1]!
    await child.goto(site.baseUrl + '/cookiebot.html')
    const frame = page.frameLocator('iframe')
    await frame.locator('#cta').waitFor()
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(() => frame.locator('#cta').click(), page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([])
  })

  it('warns when the page puts a listener ahead of the monitor in a friendly iframe', async () => {
    // The choice click in the frame is stopped before the monitor sees it, so the frame reports
    // no click. Only the other click is seen, which alone would pass for the choice.
    await page.goto(site.baseUrl + '/friendly-iframe.html?hostile')
    const frame = page.frameLocator('iframe')
    await frame.locator('#ad').waitFor()
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#cta')
      await frame.locator('#ad').click()
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([MONITOR_LOST_WARNING])
  })

  it('does not warn after a wait that leaves the monitor running, through a navigation', async () => {
    await evidence.capture('before-consent', page)
    await evidence.watchChoice(async () => {
      await page.click('#cta')
      // A banner whose choice reloads the page.
      await page.evaluate(() => location.reload())
    }, page)
    evidence.consentDriverDone()
    await evidence.capture('after-consent', page)
    expect((await evidence.finish()).warnings).toEqual([])
  })

  it('knows the monitor came too late when it was installed after the page scripts ran', async () => {
    // As if the setup had lost gtm-preview's first navigation: runImmediately installs it in a
    // document whose scripts have run, where a listener of the page could come first.
    const late = await browser.newContext()
    const target = await late.newPage()
    await target.goto(site.baseUrl + '/')
    const monitor = await startMonitor(await late.newCDPSession(target), { click() {}, lost() {} })
    expect(await monitor.live()).toBe('missing')
    // The next document gets it before any of its scripts.
    await target.goto(site.baseUrl + '/page2.html')
    expect(await monitor.live()).toBe('live')
  })

  it('knows the click monitor is missing from a page it did not set up', async () => {
    // The page opens before the recorder is attached, as if its setup had lost the race.
    const late = await browser.newContext()
    const missed = await late.newPage()
    const recorder = await startSessionEvidence({ dir: await scratch(), label: 'late' })
    await recorder.attach(late)
    await missed.goto(site.baseUrl + '/')
    expect(await recorder.monitorLive(missed)).toBe('missing')
    await recorder.abandon(silent)
  })

  it('ends before-consent once it is captured when nothing is clicked', async () => {
    const start = Date.now()
    await evidence.capture('before-consent', page)
    const captured = Date.now()
    await evidence.capture('end', page)
    const { phases, warnings } = await evidence.finish()
    expect(warnings).toEqual([])
    expect(phases).toEqual([
      { phase: 'before-consent', until: expect.any(Number) as number },
      { phase: 'end' },
    ])
    expect(phases[0]!.until).toBeGreaterThanOrEqual(start)
    expect(phases[0]!.until).toBeLessThanOrEqual(captured)
  })

  it('gives what was captured a manifest when the session fails', async () => {
    await evidence.capture('before-consent', page)
    await evidence.abandon(silent)
    const paths = (await readManifest()).files.map((f) => f.path)
    expect(paths.filter((p) => p.endsWith('-before-consent.png'))).toHaveLength(1)
    expect(paths.filter((p) => p.endsWith('.webm'))).toHaveLength(1)
  })

  it('does so when the browser is already gone', async () => {
    await evidence.capture('before-consent', page)
    await browser.close()
    await evidence.abandon(silent)
    expect((await readManifest()).files.length).toBeGreaterThanOrEqual(3)
  })

  it('leaves the directory empty when nothing was captured, so a retry can use it', async () => {
    const popup = await context.newPage()
    await popup.close()
    await evidence.abandon(silent)
    expect(await readdir(dir)).toEqual([])
    await open()
    await evidence.capture('end', page)
    await expect(evidence.finish()).resolves.toBeDefined()
  })
})
