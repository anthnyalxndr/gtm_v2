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
  newContextError: undefined as Error | undefined,
}))

// Enough of Playwright for runSession, with no browser: `goto` asks for both containers the way
// the page's snippets would, through the routes runSession registered.
vi.mock('playwright', () => {
  type Handler = (route: unknown) => Promise<void>
  const newPage = () => {
    const routes: [unknown, Handler][] = []
    return {
      exposeBinding: async () => {},
      addInitScript: async () => {},
      route: async (match: unknown, handler: Handler) => void routes.push([match, handler]),
      goto: async () => {
        fake.calls.push('goto')
        for (const id of CONTAINERS) {
          const url = `https://www.googletagmanager.com/gtm.js?id=${id}`
          const route = {
            request: () => ({ url: () => url, postData: () => null }),
            fetch: async () => ({ status: () => fake.status[id] ?? 200 }),
            fulfill: async () => {},
          }
          for (const [match, handler] of routes) {
            if (typeof match === 'function' && match(new URL(url))) await handler(route)
          }
        }
      },
      click: async () => void fake.calls.push('click'),
      waitForTimeout: async () => void fake.calls.push('settle'),
    }
  }
  const context = {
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
    await runSession(scenario())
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
    expect(report.errors[0]).toBe(`the ${name} hook failed and ended the run: boom`)
    for (const call of neverRun) expect(fake.calls).not.toContain(call)
    expect(fake.calls.slice(-2)).toEqual(['context closed', 'browser closed'])
  })

  it('blames nothing on the page when the run ended before it loaded', async () => {
    const onContext = async () => Promise.reject(new Error('boom'))
    const raw = await runSession(scenario(), { onContext })
    expect(raw.errors).toEqual(['the onContext hook failed and ended the run: boom'])
  })

  it('reports context options the browser refuses, and still rejects when it had none', async () => {
    fake.newContextError = new Error('bad option')
    const raw = await runSession(scenario(), { contextOptions: { locale: '?' } })
    expect(raw.errors).toEqual(['the contextOptions hook failed and ended the run: bad option'])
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
