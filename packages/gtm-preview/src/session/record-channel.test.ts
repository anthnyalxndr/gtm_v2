import type { BrowserContext, Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { LATE_NOTICE, newChannelNames, type EmittedItem } from './debug-queue'
import { openRecordChannel, parseItem } from './record-channel'

/** A CDP session whose events a test fires itself, and what was sent through it. */
function fakeSession(opts: { live?: boolean; existing?: { id: number; origin: string }[] } = {}) {
  const handlers = new Map<string, (event: unknown) => void>()
  const sent: { method: string; params?: Record<string, unknown> }[] = []
  return {
    sent,
    fire: (event: string, payload: unknown) => handlers.get(event)?.(payload),
    on: (event: string, handler: (event: unknown) => void) => void handlers.set(event, handler),
    send: async (method: string, params?: Record<string, unknown>) => {
      sent.push({ method, params })
      // `runImmediately` makes a world in each document that already exists, before it answers.
      if (method === 'Page.addScriptToEvaluateOnNewDocument') {
        for (const { id, origin } of opts.existing ?? []) {
          handlers.get('Runtime.executionContextCreated')?.({
            context: { id, name: params?.worldName, origin, auxData: { frameId: `f${id}` } },
          })
        }
      }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
      if (method === 'Runtime.evaluate') return { result: { value: opts.live ?? true } }
      return {}
    },
  }
}

async function open(opts: Parameters<typeof fakeSession>[0] = {}) {
  const session = fakeSession(opts)
  const context = { newCDPSession: async () => session } as unknown as BrowserContext
  const page = { on: () => {} } as unknown as Page
  const names = newChannelNames()
  const items: EmittedItem[] = []
  const warnings: string[] = []
  const channel = await openRecordChannel(context, page, names, {
    item: (item) => items.push(item),
    warn: (message) => warnings.push(message),
  })
  const world = (id: number, origin: string) =>
    session.fire('Runtime.executionContextCreated', {
      context: { id, name: names.world, origin, auxData: { frameId: 'main' } },
    })
  const call = (payload: string, executionContextId = 1, name = names.binding) =>
    session.fire('Runtime.bindingCalled', { name, payload, executionContextId })
  return { session, names, items, warnings, channel, world, call }
}

const record = (eventName: string) =>
  JSON.stringify({ kind: 'record', value: { messageType: 'EVENT_STARTED', key: { eventName } } })

describe('openRecordChannel', () => {
  it('installs the binding and the script in one isolated world, for new documents and the current one', async () => {
    const { session, names } = await open()
    expect(session.sent.map((s) => s.method)).toEqual([
      'Page.enable',
      'Runtime.enable',
      'Runtime.addBinding',
      'Page.addScriptToEvaluateOnNewDocument',
    ])
    expect(session.sent[2]!.params).toEqual({
      name: names.binding,
      executionContextName: names.world,
    })
    expect(session.sent[3]!.params).toMatchObject({ worldName: names.world, runImmediately: true })
  })

  it('passes on what the isolated world sends and nothing another binding sends', async () => {
    const { items, call, world } = await open()
    world(1, 'https://example.test')
    call(record('a'))
    call(record('b'), 1, 'someOtherBinding')
    call('not json')
    expect(items).toEqual([
      { kind: 'record', value: { messageType: 'EVENT_STARTED', key: { eventName: 'a' } } },
    ])
  })

  it('warns once per origin when items come from a document set up after its scripts ran', async () => {
    const { items, warnings, call, world } = await open()
    world(1, 'https://example.test')
    world(2, 'https://ads.example')
    call(record('early'), 1)
    call(LATE_NOTICE, 2)
    expect(warnings).toEqual([])
    call(record('late'), 2)
    call(record('later'), 2)
    expect(items).toHaveLength(3)
    expect(warnings).toEqual([
      "debug records from a frame of https://ads.example came through a channel set up after that frame's own scripts ran, so that frame could have dropped or altered them",
    ])
  })

  it('treats a document that existed before the setup as late, whatever its script says', async () => {
    const { items, warnings, call } = await open({
      existing: [{ id: 7, origin: 'https://widget.example' }],
    })
    call(record('from-existing'), 7)
    expect(items).toHaveLength(1)
    expect(warnings).toEqual([
      expect.stringContaining('debug records from a frame of https://widget.example came through'),
    ])
  })

  it('treats a world it never saw created as late', async () => {
    const { items, warnings, call } = await open()
    call(record('unknown'), 42)
    expect(items).toHaveLength(1)
    expect(warnings).toEqual([expect.stringContaining('a frame of an unknown origin')])
  })

  it('answers whether the isolated world of the main frame has met the main-world half', async () => {
    const yes = await open()
    expect(await yes.channel.live()).toBe(false)
    yes.world(1, 'https://example.test')
    expect(await yes.channel.live()).toBe(true)
    const no = await open({ live: false })
    no.world(1, 'https://example.test')
    expect(await no.channel.live()).toBe(false)
  })

  it('makes fresh random names for every session', () => {
    const a = newChannelNames()
    const b = newChannelNames()
    for (const key of Object.keys(a) as (keyof typeof a)[]) {
      expect(a[key]).not.toBe(b[key])
      expect(a[key]).toMatch(/[0-9a-f]{24}$/)
    }
  })
})

describe('parseItem', () => {
  it('accepts a record or a dataLayer push and nothing else', () => {
    expect(parseItem(record('a'))).toEqual({
      kind: 'record',
      value: { messageType: 'EVENT_STARTED', key: { eventName: 'a' } },
    })
    const push = { capturedAt: 1, pageUrl: 'https://example.test/', value: { event: 'x' } }
    expect(parseItem(JSON.stringify({ kind: 'dataLayer', value: push }))).toEqual({
      kind: 'dataLayer',
      value: push,
    })
    for (const payload of [
      '',
      '1',
      'null',
      '{"kind":"other","value":{}}',
      '{"kind":"record","value":[]}',
      LATE_NOTICE,
    ]) {
      expect(parseItem(payload)).toBeUndefined()
    }
  })
})
