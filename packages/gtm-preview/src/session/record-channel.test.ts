import type { BrowserContext, Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { newChannelNames, type EmittedItem } from './debug-queue'
import {
  frameName,
  openRecordChannel,
  parseAnswer,
  parseItem,
  parsePayload,
} from './record-channel'

interface FakeFrame {
  id: string
  childFrames?: FakeFrame[]
}

/** A CDP session whose events a test fires itself, and what was sent through it. */
function fakeSession(
  opts: {
    /** Isolated-world contexts that answer a ping, with nothing held or dropped. */
    answering?: Set<number>
    /** What a context's ping returns, where it is not simply "0 0". */
    answers?: Map<number, string>
    tree?: FakeFrame
    existing?: { id: number; origin: string; frameId?: string }[]
  } = {},
) {
  const handlers = new Map<string, (event: unknown) => void>()
  const sent: { method: string; params?: Record<string, unknown> }[] = []
  const toTree = (f: FakeFrame): unknown => ({
    frame: { id: f.id },
    childFrames: (f.childFrames ?? []).map(toTree),
  })
  return {
    sent,
    fire: (event: string, payload: unknown) => handlers.get(event)?.(payload),
    on: (event: string, handler: (event: unknown) => void) => void handlers.set(event, handler),
    send: async (method: string, params?: Record<string, unknown>) => {
      sent.push({ method, params })
      // `runImmediately` makes a world in each document that already exists, before it answers.
      if (method === 'Page.addScriptToEvaluateOnNewDocument') {
        for (const { id, origin, frameId } of opts.existing ?? []) {
          handlers.get('Runtime.executionContextCreated')?.({
            context: {
              id,
              name: params?.worldName,
              origin,
              auxData: { frameId: frameId ?? `f${id}` },
            },
          })
        }
      }
      if (method === 'Page.getFrameTree') return { frameTree: toTree(opts.tree ?? { id: 'main' }) }
      if (method === 'Runtime.evaluate') {
        const id = params?.contextId as number
        return {
          result: { value: opts.answers?.get(id) ?? (opts.answering?.has(id) ? '0 0' : null) },
        }
      }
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
  const world = (id: number, origin: string, frameId = 'main') =>
    session.fire('Runtime.executionContextCreated', {
      context: { id, name: names.world, origin, auxData: { frameId } },
    })
  const call = (payload: string, executionContextId = 1, name = names.binding) =>
    session.fire('Runtime.bindingCalled', { name, payload, executionContextId })
  return { session, names, items, warnings, channel, world, call }
}

let seq = 0
const record = (eventName: string, n = seq++) =>
  `${n}\n${JSON.stringify({ kind: 'record', value: { messageType: 'EVENT_STARTED', key: { eventName } } })}`

describe('openRecordChannel', () => {
  it('installs the binding and the script in one isolated world, for new documents and the current one', async () => {
    const { session, names } = await open()
    expect(session.sent.map((s) => s.method)).toEqual([
      'Page.enable',
      'Runtime.enable',
      'Runtime.addBinding',
      'Page.addScriptToEvaluateOnNewDocument',
      'Page.getFrameTree',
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

  it('drops an item handed off again under a number it already passed on, and no other', async () => {
    const { items, call, world } = await open()
    world(1, 'https://example.test')
    world(2, 'https://example.test', 'child')
    call(record('first', 0), 1)
    call(record('first again', 0), 1)
    call(record('second', 1), 1)
    // A lower number not yet seen is a different item, and is passed on.
    call(record('late', 3), 1)
    call(record('earlier', 2), 1)
    // Numbers belong to one document's world: another frame starts at 0 too.
    call(record('other frame', 0), 2)
    expect(items.map((i) => (i.value as { key: { eventName: string } }).key.eventName)).toEqual([
      'first',
      'second',
      'late',
      'earlier',
      'other frame',
    ])
  })

  it('treats a document that existed before the setup as late', async () => {
    const { items, warnings, call } = await open({
      existing: [{ id: 7, origin: 'https://widget.example' }],
    })
    call(record('from-existing'), 7)
    call(record('again'), 7)
    expect(items).toHaveLength(2)
    expect(warnings).toEqual([
      "debug records from a frame of https://widget.example came through a channel set up after that frame's own scripts ran, so that frame could have dropped or altered them",
    ])
  })

  it('treats a world it never saw created as late', async () => {
    const { items, warnings, call } = await open()
    call(record('unknown'), 42)
    expect(items).toHaveLength(1)
    expect(warnings).toEqual([expect.stringContaining('a frame of an unknown origin')])
  })

  it('names a sandboxed frame by what it is rather than by its opaque origin', async () => {
    const { warnings, call } = await open({ existing: [{ id: 3, origin: '://' }] })
    call(record('sandboxed'), 3)
    expect(warnings).toEqual([
      "debug records from a sandboxed frame with an opaque origin came through a channel set up after that frame's own scripts ran, so that frame could have dropped or altered them",
    ])
    expect(['null', '', '://'].map(frameName)).toEqual(
      Array(3).fill('a sandboxed frame with an opaque origin'),
    )
  })

  it('checks every frame and names those whose halves no longer reach each other', async () => {
    const tree = { id: 'main', childFrames: [{ id: 'child', childFrames: [{ id: 'grandchild' }] }] }
    const all = await open({ tree, answering: new Set([1, 2, 3]) })
    all.world(1, 'https://example.test', 'main')
    all.world(2, 'https://example.test', 'child')
    all.world(3, 'https://ads.example', 'grandchild')
    expect(await all.channel.check()).toEqual([])

    const some = await open({ tree, answering: new Set([1]) })
    some.world(1, 'https://example.test', 'main')
    some.world(2, 'https://example.test', 'child')
    // The grandchild has no isolated world at all.
    expect(await some.channel.check()).toEqual([
      { main: false, where: 'a frame of https://example.test' },
      { main: false, where: 'a frame of an unknown origin' },
    ])

    const none = await open({ answering: new Set() })
    none.world(1, 'https://example.test')
    expect(await none.channel.check()).toEqual([
      { main: true, where: 'a frame of https://example.test' },
    ])
  })

  it('names a frame that still holds items, and warns once about dropped ones', async () => {
    const tree = { id: 'main', childFrames: [{ id: 'child' }] }
    const { world, channel, warnings } = await open({
      tree,
      answers: new Map([
        [1, '0 3'],
        [2, '5 0'],
      ]),
    })
    world(1, 'https://example.test', 'main')
    world(2, 'https://ads.example', 'child')
    expect(await channel.check()).toEqual([
      { main: false, where: 'a frame of https://ads.example', held: 5 },
    ])
    await channel.check()
    expect(warnings).toEqual([
      'some debug records or dataLayer pushes in the page were dropped, because the page pushed more than the tool could hold while they waited to be handed off, or pushed them with almost no stack left',
    ])
  })

  it('warns once when the page half says it dropped items, and passes the count on as nothing else', async () => {
    const { items, warnings, call, world } = await open()
    world(1, 'https://example.test')
    call(`0\n${JSON.stringify({ kind: 'dropped', value: { count: 4 } })}`)
    call(`1\n${JSON.stringify({ kind: 'dropped', value: { count: 2 } })}`)
    // Any other frame is named by its origin.
    world(2, 'https://ads.example', 'child')
    call(`0\n${JSON.stringify({ kind: 'dropped', value: { count: 1 } })}`, 2)
    expect(items).toEqual([])
    expect(warnings).toEqual([
      'some debug records or dataLayer pushes in the page were dropped, because the page pushed more than the tool could hold while they waited to be handed off, or pushed them with almost no stack left',
      'some debug records or dataLayer pushes in a frame of https://ads.example were dropped, because the page pushed more than the tool could hold while they waited to be handed off, or pushed them with almost no stack left',
    ])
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

describe('parseAnswer', () => {
  it('reads the held and dropped counts and nothing else', () => {
    expect(parseAnswer('2 7')).toEqual({ held: 2, dropped: 7 })
    for (const value of [null, true, '', '2', '2 x', '-1 0', ' 2 7', 27]) {
      expect(parseAnswer(value)).toBeUndefined()
    }
  })
})

describe('parsePayload and parseItem', () => {
  it('accept a numbered record or dataLayer push and nothing else', () => {
    expect(parsePayload(record('a', 5))).toEqual({
      seq: 5,
      item: { kind: 'record', value: { messageType: 'EVENT_STARTED', key: { eventName: 'a' } } },
    })
    const push = { capturedAt: 1, pageUrl: 'https://example.test/', value: { event: 'x' } }
    expect(parseItem(JSON.stringify({ kind: 'dataLayer', value: push }))).toEqual({
      kind: 'dataLayer',
      value: push,
    })
    for (const payload of ['', '1', '\n{}', '-1\n{}', 'x\n{}', record('a').split('\n')[1]!]) {
      expect(parsePayload(payload)).toBeUndefined()
    }
    expect(parseItem('{"kind":"dropped","value":{"count":3}}')).toEqual({
      kind: 'dropped',
      count: 3,
    })
    for (const count of [0, -1, 1.5, '3', null]) {
      expect(parseItem(JSON.stringify({ kind: 'dropped', value: { count } }))).toBeUndefined()
    }
    for (const text of [
      '',
      '1',
      'null',
      '{"kind":"other","value":{}}',
      '{"kind":"record","value":[]}',
    ]) {
      expect(parseItem(text)).toBeUndefined()
    }
  })
})
