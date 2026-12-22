import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildReport } from '../report/parse-records'
import type { InstrumentedContainer, RunnableScenario } from '../scenario/schema'
import { parseScenario } from '../scenario/schema'
import { ContainerLoadError, runSession, type RunOptions } from './run-session'

const CONTAINERS = ['GTM-AAAAAAA', 'GTM-BBBBBBB']

/** What the fake browser was asked to do, in order, and the HTTP status Google answers with. */
const fake = vi.hoisted(() => ({
  calls: [] as string[],
  status: {} as Record<string, number>,
  /** Containers the page asks for only when `requestLate` is called, after it has loaded. */
  late: [] as string[],
  /** Containers the page loads that the scenario does not name. */
  unnamed: [] as string[],
  clickError: undefined as Error | undefined,
  newContextError: undefined as Error | undefined,
  /** Whether the record channel's isolated world answers the check after load. */
  channelLive: true,
}))

// Enough of Playwright for runSession, with no browser: `goto` asks for the containers the way
// the page's snippets would, through the routes runSession registered.
vi.mock('playwright', () => {
  type Handler = (route: unknown) => Promise<void>
  const newPage = () => {
    const routes: [unknown, Handler][] = []
    const request = async (ids: string[]) => {
      for (const id of ids) {
        const url = `https://www.googletagmanager.com/gtm.js?id=${id}`
        const route = {
          request: () => ({ url: () => url, postData: () => null }),
          fetch: async () => ({ status: () => fake.status[id] ?? 200 }),
          fulfill: async () => {},
          continue: async () => {},
        }
        for (const [match, handler] of routes) {
          if (typeof match === 'function' && match(new URL(url))) await handler(route)
        }
      }
    }
    return {
      on: () => {},
      addInitScript: async () => {},
      route: async (match: unknown, handler: Handler) => void routes.push([match, handler]),
      goto: async () => {
        fake.calls.push('goto')
        await request(CONTAINERS.filter((id) => !fake.late.includes(id)))
        await request(fake.unnamed)
      },
      requestLate: () => request(fake.late),
      click: async () => {
        fake.calls.push('click')
        if (fake.clickError) throw fake.clickError
      },
      waitForTimeout: async () => void fake.calls.push('settle'),
    }
  }
  // The record channel's CDP session: its isolated world comes up in the main frame and answers
  // the check after load.
  const cdpSession = () => {
    const handlers = new Map<string, (event: unknown) => void>()
    return {
      on: (event: string, handler: (event: unknown) => void) => void handlers.set(event, handler),
      send: async (method: string, params?: { worldName?: string }) => {
        if (method === 'Page.addScriptToEvaluateOnNewDocument') {
          handlers.get('Runtime.executionContextCreated')?.({
            context: {
              id: 1,
              name: params?.worldName,
              origin: 'https://example.test',
              auxData: { frameId: 'main' },
            },
          })
        }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
        if (method === 'Runtime.evaluate')
          return { result: { value: fake.channelLive ? '0 0' : null } }
        return {}
      },
    }
  }
  const context = {
    newCDPSession: async () => cdpSession(),
    addInitScript: async (script: string) => void fake.calls.push(`init script ${script}`),
    newPage: async () => {
      fake.calls.push('new page')
      return newPage()
    },
    close: async () => void fake.calls.push('context closed'),
  }
  const browser = {
    newContext: async (options?: unknown) => {
      if (fake.newContextError) throw fake.newContextError
      fake.calls.push(`new context ${JSON.stringify(options ?? {})}`)
      return context
    },
    close: async () => void fake.calls.push('browser closed'),
  }
  return { chromium: { launch: async () => browser } }
})

const scenario = (): RunnableScenario => {
  const containers = CONTAINERS.map((id): InstrumentedContainer => ({
    id,
    environment: 2,
    authCode: `code-${id}`,
    codeSource: 'cache',
  }))
  const base = parseScenario({
    name: 'fake',
    startUrl: 'https://example.test/',
    container: { id: CONTAINERS[0], environment: 2 },
    settleMs: 10,
    steps: [{ kind: 'click', selector: '#a' }],
  })
  return {
    ...base,
    container: { ...base.container, environment: 2 },
    authCode: containers[0]!.authCode,
    containers,
  }
}

const hooks = (): Required<
  Pick<RunOptions, 'contextOptions' | 'initScripts' | 'onContext' | 'afterLoad' | 'beforeClose'>
> => {
  const slowly = (name: string) => async () => {
    await new Promise((r) => setTimeout(r, 5))
    fake.calls.push(name)
  }
  return {
    contextOptions: { locale: 'en-US' },
    initScripts: ['one', 'two'],
    onContext: slowly('onContext'),
    afterLoad: slowly('afterLoad'),
    beforeClose: slowly('beforeClose'),
  }
}

beforeEach(() => {
  fake.calls = []
  fake.status = {}
  fake.newContextError = undefined
  fake.late = []
  fake.unnamed = []
  fake.clickError = undefined
  fake.channelLive = true
})

describe('runSession hooks', () => {
  it('awaits each hook at its place in the run', async () => {
    await runSession(scenario(), hooks())
    expect(fake.calls).toEqual([
      'new context {"locale":"en-US"}',
      'init script one',
      'init script two',
      'onContext',
      'new page',
      'goto',
      'afterLoad',
      'click',
      'settle',
      'beforeClose',
      'context closed',
      'browser closed',
    ])
  })

  it('runs without any hook', async () => {
    expect(await runSession(scenario())).not.toHaveProperty('failedHook')
    expect(fake.calls).toEqual([
      'new context {}',
      'new page',
      'goto',
      'click',
      'settle',
      'context closed',
      'browser closed',
    ])
  })

  it.each([
    ['onContext', ['new page', 'goto', 'afterLoad', 'click', 'beforeClose']],
    ['afterLoad', ['click', 'beforeClose']],
    ['beforeClose', []],
  ] as const)('a throwing %s ends the run and is reported', async (name, neverRun) => {
    const raw = await runSession(scenario(), {
      ...hooks(),
      [name]: () => {
        throw new Error('boom')
      },
    })
    const s = scenario()
    const report = buildReport(raw, {
      scenario: { name: s.name, startUrl: s.startUrl },
      container: s.container,
      hitPolicy: s.hits,
    })
    expect(report.failedHook).toBe(name)
    expect(report.errors[0]).toBe(`the ${name} hook failed and ended the run: boom`)
    for (const call of neverRun) expect(fake.calls).not.toContain(call)
    expect(fake.calls.slice(-2)).toEqual(['context closed', 'browser closed'])
  })

  it('puts the hook message before a warning recorded while the page loaded', async () => {
    fake.unnamed = ['GTM-UNNAMED']
    const afterLoad = async () => Promise.reject(new Error('boom'))
    const raw = await runSession(scenario(), { afterLoad })
    expect(raw.errors).toEqual([
      'the afterLoad hook failed and ended the run: boom',
      expect.stringContaining(
        'container GTM-UNNAMED is on the page but the scenario does not name',
      ),
      'no EVENT_STARTED records: the debug build did not run',
    ])
  })

  it('blames nothing on the page when the run ended before it loaded', async () => {
    const onContext = async () => Promise.reject(new Error('boom'))
    const raw = await runSession(scenario(), { onContext })
    expect(raw.errors).toEqual(['the onContext hook failed and ended the run: boom'])
    expect(raw.failedHook).toBe('onContext')
  })

  it('reports context options the browser refuses, and still rejects when it had none', async () => {
    fake.newContextError = new Error('bad option')
    const raw = await runSession(scenario(), { contextOptions: { locale: '?' } })
    expect(raw.errors).toEqual(['the contextOptions hook failed and ended the run: bad option'])
    expect(raw.failedHook).toBe('contextOptions')
    await expect(runSession(scenario())).rejects.toBe(fake.newContextError)
    expect(fake.calls).toEqual(['browser closed', 'browser closed'])
  })

  it('keeps the authorization code out of a reported hook error', async () => {
    const raw = await runSession(scenario(), {
      beforeClose: () => Promise.reject(new Error('saw code-GTM-AAAAAAA')),
    })
    expect(JSON.stringify(raw)).not.toContain('code-GTM-AAAAAAA')
  })
})

describe('a rejected container', () => {
  it('names every refused container before any hook or step runs', async () => {
    fake.status = { 'GTM-AAAAAAA': 403, 'GTM-BBBBBBB': 403 }
    const err = await runSession(scenario(), hooks()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ContainerLoadError)
    expect((err as ContainerLoadError).rejected).toEqual(CONTAINERS)
    expect(fake.calls).not.toContain('afterLoad')
    expect(fake.calls).not.toContain('click')
  })

  it('names only the second container when the primary loaded', async () => {
    fake.status = { 'GTM-BBBBBBB': 403 }
    const err = await runSession(scenario()).catch((e: unknown) => e)
    expect((err as ContainerLoadError).rejected).toEqual(['GTM-BBBBBBB'])
  })
})

describe('a container rejected after the page loaded', () => {
  // The second container's snippet runs late, as one a tag manager or a click injects would.
  const requestLate = (page: Page) =>
    (page as unknown as { requestLate: () => Promise<void> }).requestLate()
  beforeEach(() => {
    fake.late = ['GTM-BBBBBBB']
    fake.status = { 'GTM-BBBBBBB': 403 }
  })
  const rejectsWithRetryableError = async (run: Promise<unknown>) => {
    const err = await run.catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ContainerLoadError)
    expect((err as ContainerLoadError).rejected).toEqual(['GTM-BBBBBBB'])
  }

  it('is reported in place of an afterLoad hook that then failed', async () => {
    const afterLoad = async (page: Page) => {
      await requestLate(page)
      throw new Error('boom')
    }
    await rejectsWithRetryableError(runSession(scenario(), { afterLoad }))
  })

  it('is reported in place of a step that then failed', async () => {
    fake.clickError = new Error('no such element')
    await rejectsWithRetryableError(runSession(scenario(), { afterLoad: requestLate }))
  })

  it('is reported in place of a flow driver that then failed', async () => {
    const driverPath = fileURLToPath(
      new URL('../../test/fixtures/drivers/throws.mjs', import.meta.url),
    )
    const withDriver = { ...scenario(), steps: [], driverPath }
    await rejectsWithRetryableError(runSession(withDriver, { afterLoad: requestLate }))
  })

  it('is only a warning when everything after it worked', async () => {
    const raw = await runSession(scenario(), { afterLoad: requestLate })
    expect(raw.failedHook).toBeUndefined()
    expect(raw.errors).toContain('container GTM-BBBBBBB request returned HTTP 403')
  })
})

describe('the record channel', () => {
  it('warns when its two halves do not reach each other once the page has loaded and at the end', async () => {
    fake.channelLive = false
    const raw = await runSession(scenario())
    expect(raw.errors).toEqual(
      expect.arrayContaining([
        "the tool's debug record channel was not working in the page after it loaded, so debug records from it may be missing",
        "the tool's debug record channel was not working in the page when the session ended, so debug records from it may be missing",
      ]),
    )
  })
})
