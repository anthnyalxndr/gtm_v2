import { randomBytes } from 'node:crypto'

/** Names of the globals the container's debug build and our recorder use. */
export const DEBUG_QUEUE_GLOBAL = 'google.tagmanager.debugui2.queue'
export const RECORDS_GLOBAL = '__gtmPreviewRecords'
export const DATALAYER_GLOBAL = '__gtmPreviewDataLayer'

export type EmittedItem =
  { kind: 'record'; value: RawRecord } | { kind: 'dataLayer'; value: RawDataLayerPush }

/** A record as pushed by the debug build, with our capture timestamp added. */
export interface RawRecord {
  capturedAt: number
  pageUrl?: string
  pageTitle?: string
  messageType: string
  containerProduct?: string
  version?: string
  key?: {
    publicId?: string
    eventId?: number
    eventName?: string
    tagName?: string
    groupId?: string
    targetRef?: { ctid?: string; isDestination?: boolean; canonicalId?: string }
  }
  consentData?: unknown
  [k: string]: unknown
}

export interface RawDataLayerPush {
  capturedAt: number
  pageUrl: string
  /** The pushed value after JSON round-trip. Arrays (gtag command form) are kept as arrays. */
  value: unknown
}

/**
 * The private names of one session's record channel, random so that nothing a page could learn
 * from an earlier run helps it. None of them may reach a report, an export or a log.
 */
export interface ChannelNames {
  /** The CDP isolated world that hands records to Node. Page scripts run in the main world. */
  world: string
  /** The binding that only that world can call. */
  binding: string
  /** Marks the node the two worlds meet on, while no page script has run yet. */
  rendezvous: string
  /** The event type that carries an item from the main world to the isolated world. */
  item: string
  /** The event type each side sends when it finds the other already waiting. */
  hello: string
}

export function newChannelNames(): ChannelNames {
  const hex = () => randomBytes(12).toString('hex')
  return {
    world: `gtm-preview-channel-${hex()}`,
    binding: `__gtmPreviewChannel_${hex()}`,
    rendezvous: `gtm-preview-rendezvous-${hex()}`,
    item: `gtm-preview-item-${hex()}`,
    hello: `gtm-preview-hello-${hex()}`,
  }
}

/** Where the isolated world keeps its state, for the check after load. Only that world sees it. */
export const CHANNEL_STATE = '__gtmPreviewChannelState'
/** What the isolated world sends once when it was set up after the document's own scripts ran. */
export const LATE_NOTICE = '{"kind":"late"}'
/** The most items the main world holds for an isolated world that has not answered yet. */
const MAX_BUFFERED = 10_000

/**
 * The main-world half of the record channel, installed before any page script runs. GTM's debug
 * build and the page's dataLayer live in the main world, so this half has to as well: it owns the
 * debug queue, resumes a paused container, and wraps `dataLayer.push`. It hands every record and
 * push to the isolated world (`isolatedChannelScript`) and keeps a copy in the in-page arrays,
 * which exist only for `waitForFunction` polling within one page.
 *
 * The page is not trusted, and runs after this script in the same world. So everything this script
 * does once page scripts may have run goes through references it took before them, and it never
 * calls a method, getter or setter that the page could replace:
 * - The queue's `push` cannot be replaced or deleted, and the queue global cannot be redefined.
 * - Records are copied by a serialiser of its own that reads only own properties and ignores
 *   `toJSON`, and the capture time, URL and title are written last so a record cannot set them.
 * - The hand-off writes the item into a comment node that neither the document nor any page
 *   script can reach, and dispatches an event on it. Only the two halves of the channel hold that
 *   node: they find each other through the document before the page's first script, and the node
 *   is removed from the document at once. A detached node's event reaches only its own listeners.
 *
 * What the page can still do is in AGENTS.md, "What a hostile page can do to the record stream".
 */
export function debugQueueInitScript(names: ChannelNames): string {
  return `(() => {
  // Strict, so a getter of the page's that a copy calls cannot climb \`caller\` into this script.
  'use strict';
  const QUEUE = ${JSON.stringify(DEBUG_QUEUE_GLOBAL)};
  const RECORDS = ${JSON.stringify(RECORDS_GLOBAL)};
  const DL = ${JSON.stringify(DATALAYER_GLOBAL)};
  const TOKEN = ${JSON.stringify(names.rendezvous)};
  const ITEM = ${JSON.stringify(names.item)};
  const HELLO = ${JSON.stringify(names.hello)};
  // Taken before any page script runs. A page that replaces the originals later changes none of these.
  const apply = Reflect.apply;
  const create = Object.create;
  const keys = Object.keys;
  const defineProperty = Object.defineProperty;
  const describe = Object.getOwnPropertyDescriptor;
  const hasOwn = Object.prototype.hasOwnProperty;
  const isArray = Array.isArray;
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const isFinite = Number.isFinite;
  const now = Date.now;
  const getTime = Date.prototype.getTime;
  const toISOString = Date.prototype.toISOString;
  const weakSet = new WeakSet();
  const weakHas = WeakSet.prototype.has;
  const weakAdd = WeakSet.prototype.add;
  const delay = setTimeout;
  const EventCtor = Event;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const setData = describe(CharacterData.prototype, 'data').set;
  const getTitle = describe(Document.prototype, 'title').get;
  const loc = location;
  const doc = document;
  const win = window;

  // Meet the isolated world on a comment node. Whichever half runs first puts it in the document;
  // the second takes it out and says hello. No page script has run yet, so none can see it.
  let node = null;
  const kids = doc.childNodes;
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i];
    if (c.nodeType === 8 && c.data === TOKEN) node = c;
  }
  let connected = false;
  // Items sent before the isolated world answered, in order, in an object no prototype reaches.
  const held = create(null);
  let heldCount = 0;
  const handOff = (text) => {
    apply(setData, node, [text]);
    apply(dispatch, node, [new EventCtor(ITEM)]);
  };
  const send = (text) => {
    if (connected) return handOff(text);
    if (heldCount < ${MAX_BUFFERED}) held[heldCount++] = text;
  };
  const connect = () => {
    if (connected) return;
    connected = true;
    for (let i = 0; i < heldCount; i++) handOff(held[i]);
    heldCount = 0;
  };
  if (node) {
    doc.removeChild(node);
    node.addEventListener(HELLO, connect);
    connected = true;
    node.dispatchEvent(new Event(HELLO));
  } else {
    node = doc.createComment(TOKEN);
    node.addEventListener(HELLO, connect);
    doc.appendChild(node);
  }

  // JSON text of a value, from own properties only and with no call into the page's code. Throws
  // on a cycle or a BigInt, as JSON.stringify does. A function becomes "[fn]".
  const stack = create(null);
  let depth = 0;
  const ser = (v) => {
    if (v === null) return 'null';
    const t = typeof v;
    if (t === 'string') return stringify(v);
    if (t === 'number') return isFinite(v) ? stringify(v) : 'null';
    if (t === 'boolean') return v ? 'true' : 'false';
    if (t === 'function') return '"[fn]"';
    if (t === 'bigint') throw new TypeError('BigInt');
    if (t !== 'object') return undefined;
    for (let i = 0; i < depth; i++) if (stack[i] === v) throw new TypeError('cycle');
    // A Date, told by its internal slot, becomes its ISO string as Date.prototype.toJSON makes it.
    let isDate = false;
    try { apply(getTime, v, []); isDate = true; } catch {}
    if (isDate) {
      try { return stringify(apply(toISOString, v, [])); } catch { return 'null'; }
    }
    stack[depth++] = v;
    try {
      if (isArray(v)) {
        let out = '[';
        const n = v.length;
        for (let i = 0; i < n; i++) {
          const x = apply(hasOwn, v, [i]) ? ser(v[i]) : undefined;
          out += (i ? ',' : '') + (x === undefined ? 'null' : x);
        }
        return out + ']';
      }
      return '{' + body(v) + '}';
    } finally {
      depth--;
    }
  };
  const body = (v) => {
    const ks = keys(v);
    let out = '';
    for (let i = 0; i < ks.length; i++) {
      const k = ks[i];
      const x = ser(v[k]);
      if (x === undefined) continue;
      out += (out ? ',' : '') + stringify(k) + ':' + x;
    }
    return out;
  };
  const stamp = () =>
    '"capturedAt":' + stringify(apply(now, Date, [])) + ',"pageUrl":' + stringify(loc.href);
  // The in-page copy, for waitForFunction polling. The page can reach these arrays, so this is
  // done after the hand-off and may fail. A descriptor with no prototype reads no field the page
  // put on Object.prototype.
  const append = (arr, value) => {
    try {
      const d = create(null);
      d.value = value;
      d.writable = true;
      d.enumerable = true;
      d.configurable = true;
      defineProperty(arr, arr.length, d);
    } catch {}
  };

  const records = [];
  const pushes = [];
  win[RECORDS] = records;
  win[DL] = pushes;

  const record = (m) => {
    let inner;
    try {
      inner = typeof m === 'object' && m !== null && !isArray(m) ? body(m) : undefined;
    } catch {}
    if (inner === undefined) {
      let type = 'undefined';
      // As String(m && m.messageType) said before, without calling a toString of the page's.
      try {
        const t = m && m.messageType;
        type = typeof t === 'object' && t !== null ? 'object' : typeof t === 'function' ? 'function' : '' + t;
      } catch {}
      inner = '"messageType":' + stringify(type) + ',"unserialisable":true';
    }
    let title = '';
    try { title = apply(getTitle, doc, []); } catch {}
    const json = '{' + (inner ? inner + ',' : '') + stamp() + ',"pageTitle":' + stringify(title) + '}';
    send('{"kind":"record","value":' + json + '}');
    try { append(records, parse(json)); } catch {}
    try {
      const data = m && m.messageType === 'CONTAINER_STARTING' ? m.data : undefined;
      const resume = data ? data.resume : undefined;
      if (typeof resume === 'function') {
        apply(delay, win, [() => {
          try { apply(resume, data, []); } catch (e) {
            append(records, { messageType: '__RESUME_FAILED', error: String(e), capturedAt: apply(now, Date, []) });
          }
        }, 0]);
      }
    } catch {}
  };
  const sink = { length: 0 };
  defineProperty(sink, 'push', {
    value: function push() {
      for (let i = 0; i < arguments.length; i++) record(arguments[i]);
      return 0;
    },
    enumerable: true,
  });
  defineProperty(win, QUEUE, { get: () => sink, set: () => {}, configurable: false });

  const pushed = (it, preexisting) => {
    try {
      const value = ser(it);
      if (value === undefined) return;
      const json = '{' + stamp() + ',"value":' + value + (preexisting ? ',"preexisting":true' : '') + '}';
      send('{"kind":"dataLayer","value":' + json + '}');
      append(pushes, parse(json));
    } catch {}
  };
  const wrap = (arr) => {
    if (!arr || (typeof arr !== 'object' && typeof arr !== 'function')) return arr;
    if (apply(weakHas, weakSet, [arr])) return arr;
    apply(weakAdd, weakSet, [arr]);
    const orig = arr.push;
    try {
      arr.push = function () {
        for (let i = 0; i < arguments.length; i++) pushed(arguments[i], false);
        return apply(orig, this, arguments);
      };
    } catch {}
    const n = arr.length;
    for (let i = 0; i < n; i++) if (apply(hasOwn, arr, [i])) pushed(arr[i], true);
    return arr;
  };
  let current = wrap(win.dataLayer);
  defineProperty(win, 'dataLayer', {
    get: () => current,
    set: (v) => { current = wrap(v); },
    configurable: true,
  });
})();`
}

/**
 * The isolated-world half of the record channel, installed through CDP with `worldName` and
 * `runImmediately`. That world shares the DOM with the page and none of its JavaScript, and the
 * binding exists only there, so no page script can call it, read its name, or replace it.
 *
 * It finds the main world's comment node, or leaves one for it, and passes every item that
 * arrives on that node to Node. It runs before the document's own scripts when the setup was in
 * place before the document was created. Otherwise (a frame in another process that was set up
 * after it loaded) the page may have reached the node first, so it says so once and Node warns
 * when an item comes from that document. Node does not rely on that notice alone: a page can make
 * the document look as if it were still loading, so Node also counts as late every world that
 * `runImmediately` made in a document that already existed.
 */
export function isolatedChannelScript(names: ChannelNames): string {
  return `(() => {
  const TOKEN = ${JSON.stringify(names.rendezvous)};
  const ITEM = ${JSON.stringify(names.item)};
  const HELLO = ${JSON.stringify(names.hello)};
  const BINDING = ${JSON.stringify(names.binding)};
  const STATE = ${JSON.stringify(CHANNEL_STATE)};
  if (globalThis[STATE]) return;
  const early = document.readyState === 'loading' && document.scripts.length === 0;
  const state = { early, connected: false };
  globalThis[STATE] = state;
  const send = (text) => { try { globalThis[BINDING](text); } catch {} };
  let node = null;
  for (const c of document.childNodes) if (c.nodeType === 8 && c.data === TOKEN) node = c;
  const found = node !== null;
  if (found) node.remove();
  else {
    node = document.createComment(TOKEN);
    document.appendChild(node);
  }
  if (!early) send(${JSON.stringify(LATE_NOTICE)});
  node.addEventListener(ITEM, () => send(node.data));
  node.addEventListener(HELLO, () => { state.connected = true; });
  if (found) {
    state.connected = true;
    node.dispatchEvent(new Event(HELLO));
  }
})()`
}
