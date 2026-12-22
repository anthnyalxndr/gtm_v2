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
  /** The event types of the check that both halves still reach each other. */
  ping: string
  pong: string
  /** What the isolated world writes into the node once Node has an item, for the main world to see. */
  ack: string
}

export function newChannelNames(): ChannelNames {
  const hex = () => randomBytes(12).toString('hex')
  return {
    world: `gtm-preview-channel-${hex()}`,
    binding: `__gtmPreviewChannel_${hex()}`,
    rendezvous: `gtm-preview-rendezvous-${hex()}`,
    item: `gtm-preview-item-${hex()}`,
    hello: `gtm-preview-hello-${hex()}`,
    ping: `gtm-preview-ping-${hex()}`,
    pong: `gtm-preview-pong-${hex()}`,
    ack: `gtm-preview-ack-${hex()}`,
  }
}

/** Where the isolated world keeps its state, for the checks. Only that world sees it. */
export const CHANNEL_STATE = '__gtmPreviewChannelState'
/** The most items the main world holds for an isolated world that has not taken them yet. */
const MAX_HELD = 10_000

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
 * - A same-origin frame's initial about:blank gives way to the frame's real document in the same
 *   window, and neither half runs again. The node would stay with the old document, where no
 *   listener fires, so before each hand-off it is adopted into the window's current document.
 *   Adopting keeps its listeners and does not put it in the tree.
 * - Every item carries a number, given when it is queued, and the isolated world marks the node
 *   once Node has the item. An item that was not taken, for example because the push came so deep
 *   in the stack that the binding call overflowed it, is handed off again from a microtask, then
 *   from timers, and the items after it wait behind it, so the order and the capture time stay
 *   those of the push. Node drops a number it has already seen. A copy that fails for any reason
 *   but a stack overflow keeps only the record's type at once, so it cannot hold up the queue.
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
  const PING = ${JSON.stringify(names.ping)};
  const PONG = ${JSON.stringify(names.pong)};
  const ACK = ${JSON.stringify(names.ack)};
  // Taken before any page script runs. A page that replaces the originals later changes none of these.
  const win = window;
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
  const numberValue = Number.prototype.valueOf;
  const stringValue = String.prototype.valueOf;
  const booleanValue = Boolean.prototype.valueOf;
  const bigintValue = BigInt.prototype.valueOf;
  const weakSet = new WeakSet();
  const weakHas = WeakSet.prototype.has;
  const weakAdd = WeakSet.prototype.add;
  const delay = setTimeout;
  const microtask = queueMicrotask;
  const getProto = Object.getPrototypeOf;
  const rangeErrorProto = RangeError.prototype;
  const listen = EventTarget.prototype.addEventListener;
  const EventCtor = Event;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const setData = describe(CharacterData.prototype, 'data').set;
  const getData = describe(CharacterData.prototype, 'data').get;
  const getTitle = describe(Document.prototype, 'title').get;
  const adoptNode = Document.prototype.adoptNode;
  const getDocument = (describe(win, 'document') || describe(Window.prototype, 'document')).get;
  const loc = location;
  let doc = document;

  // Meet the isolated world on a comment node. Whichever half runs first puts it in the document;
  // the second takes it out and says hello. No page script has run yet, so none can see it.
  // Putting the node in the document can run the isolated half at once, inside appendChild, so the
  // listeners go on before it is put there (see the end of the meeting, below).
  let node = null;
  const kids = doc.childNodes;
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i];
    if (c.nodeType === 8 && c.data === TOKEN) node = c;
  }
  const found = node !== null;
  if (found) doc.removeChild(node);
  else node = doc.createComment(TOKEN);
  // Keep the node with the window's document, which changes when a frame's initial about:blank
  // is replaced in the same window. Events on a node of a document that is gone reach nobody.
  const follow = () => {
    const current = apply(getDocument, win, []);
    if (current === doc) return;
    doc = current;
    apply(adoptNode, current, [node]);
  };

  // Items not yet taken, in order, in an object no prototype reaches. Each is an object with no
  // prototype too, so a setter the page put on Object.prototype sees none of its fields.
  const queue = create(null);
  let head = 0;
  let tail = 0;
  let nextSeq = 0;
  let connected = false;
  // Items dropped, because the queue was full or because a push came with too little stack to queue
  // it. The count goes to Node as an item of its own and in the answer to the isolated world's check.
  let dropped = 0;
  // Entries made in advance, for a push that comes with too little stack to make one. Taking one
  // calls nothing, so the push keeps its place in the queue; it is copied later, from a fresh stack.
  const SPARES = 8;
  // The time and URL of the last item the hook queued. A push that takes a spare entry has no stack
  // to read the clock, so it gets these: the nearest earlier time the hook knows, which keeps
  // capture times in order. The error runs one way only, and has no limit: such a record can look
  // any amount earlier than it was, and as if from an earlier URL, never later. A consumer can then
  // place it in an earlier phase, and waitForRecord can ignore it as captured before its action.
  // A page can pick that time: any earlier moment at which an item was queued, by pushing one then,
  // queuing nothing else, and then pushing that deep. It can never pick a later one.
  let lastAt = apply(now, Date, []);
  let lastUrl = loc.href;
  const spares = create(null);
  let spareCount = 0;
  while (spareCount < SPARES) spares[spareCount++] = create(null);
  // Whether a retry is pending, and when it was due. A page can cancel a timer of ours, so one that
  // is long overdue counts as gone and the next push arms another.
  let timer = false;
  let due = 0;
  let wait = 0;
  // True when Node has the item: the isolated world marks the node after its binding call returns.
  const handOff = (text, seq) => {
    follow();
    apply(setData, node, [seq + '\\n' + text]);
    apply(dispatch, node, [new EventCtor(ITEM)]);
    return apply(getData, node, []) === ACK;
  };
  // Hand off what is waiting, in order, and stop at the first item not taken. A record that could
  // not be copied when it was pushed is copied here, from a fresh task, if this is one.
  // Never runs inside itself: a getter of the page's that a copy runs can push, or dispatch an event
  // that leads here, and a second drain under the first would skip an item.
  let draining = false;
  const drain = (fresh) => {
    if (draining) return false;
    draining = true;
    try {
      if (fresh) {
        while (spareCount < SPARES) spares[spareCount++] = create(null);
        if (dropped > 0) note();
      }
      while (head < tail) {
        if (!connected) return false;
        const e = queue[head];
        if (!e.built) {
          if (!fresh) return false;
          let text;
          try { text = build(e); } catch { try { text = fallback(e); } catch { return false; } }
          e.text = text;
          e.built = true;
          e.raw = undefined;
        }
        if (e.text !== undefined) {
          let taken = false;
          try { taken = handOff(e.text, e.seq); } catch {}
          if (!taken) return false;
        }
        queue[head] = undefined;
        head++;
      }
      return true;
    } finally {
      draining = false;
    }
  };
  const tick = () => {
    timer = false;
    if (drain(true)) { wait = 0; return; }
    wait = wait === 0 ? 1 : wait < 500 ? wait * 2 : 1000;
    schedule();
  };
  // The first retry is a microtask: it runs on a fresh stack as soon as the current script ends,
  // and no page script can cancel it. Only a hand-off the isolated world keeps refusing falls back
  // to timers, with a growing delay.
  const schedule = () => {
    if (!connected) return;
    const t = apply(now, Date, []);
    if (timer && t < due + 1000) return;
    try {
      if (wait === 0) apply(microtask, win, [tick]);
      else apply(delay, win, [tick, wait]);
      timer = true;
      due = t + wait;
    } catch {}
  };
  // The number is given here, after any page code the copy ran, so numbers follow hand-off order
  // even when a getter of the page's pushed another item while this one was being copied.
  const enqueue = (e) => {
    if (tail - head >= ${MAX_HELD}) { dropped++; return; }
    if (dropped > 0) note();
    e.seq = nextSeq++;
    queue[tail++] = e;
    if (!drain(false)) schedule();
  };
  // Queue the count of dropped items as an item of its own, so it reaches Node even from a
  // document that goes away before the next check. It waits until there is room for it.
  const note = () => {
    if (tail - head >= ${MAX_HELD}) return;
    const n = create(null);
    n.seq = nextSeq++;
    n.built = true;
    n.text = '{"kind":"dropped","value":{"count":' + dropped + '}}';
    queue[tail++] = n;
    dropped = 0;
  };
  const connect = () => {
    if (connected) return;
    connected = true;
    if (!drain(true)) schedule();
  };
  node.addEventListener(HELLO, connect);
  // The isolated world's check: answer it, and hand off anything still waiting while the stack is
  // fresh, so an item a busy page left behind reaches Node by the end of the session. Only the
  // isolated half can send it, so it also says the two have met.
  // The answer, in the node's text, says how many items are still waiting and how many were dropped.
  node.addEventListener(PING, () => {
    try {
      follow();
      connect();
      if (!drain(true)) schedule();
      apply(setData, node, [(tail - head) + ' ' + dropped]);
      apply(dispatch, node, [new EventCtor(PONG)]);
    } catch {}
  });
  // A document that goes away hands off what it still holds first. Capture, and added before any
  // page script, so no listener of the page's runs before it on the window.
  // A pagehide of the page's own making is ignored: \`isTrusted\` is the event's own and cannot be
  // redefined.
  apply(listen, win, ['pagehide', (ev) => { try { if (ev.isTrusted === true) drain(true); } catch {} }, true]);
  if (found) {
    connected = true;
    node.dispatchEvent(new Event(HELLO));
  } else {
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
    // A Date and a boxed primitive, told by their internal slots, become what JSON.stringify makes
    // of them, without calling a toJSON or valueOf of the page's.
    try {
      apply(getTime, v, []);
      try { return stringify(apply(toISOString, v, [])); } catch { return 'null'; }
    } catch {}
    try { const n = apply(numberValue, v, []); return isFinite(n) ? stringify(n) : 'null'; } catch {}
    try { return stringify(apply(stringValue, v, [])); } catch {}
    try { return apply(booleanValue, v, []) ? 'true' : 'false'; } catch {}
    let big = false;
    try { apply(bigintValue, v, []); big = true; } catch {}
    if (big) throw new TypeError('BigInt');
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
  // The in-page copy, for waitForFunction polling. The page can reach these arrays, so this is
  // done once the item is queued and may fail. A descriptor with no prototype reads no field the
  // page put on Object.prototype.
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

  const stamp = (e) => '"capturedAt":' + stringify(e.at) + ',"pageUrl":' + stringify(e.url);
  const recordText = (e, inner) => {
    let title = '';
    try { title = apply(getTitle, apply(getDocument, win, []), []); } catch {}
    const json = '{' + (inner ? inner + ',' : '') + stamp(e) + ',"pageTitle":' + stringify(title) + '}';
    append(records, parse(json));
    return '{"kind":"record","value":' + json + '}';
  };
  // A record whose fields could not be copied keeps only its type.
  const fallback = (e) => {
    if (e.kind !== 'record') return undefined;
    let type = 'undefined';
    // As String(m && m.messageType) said before, without calling a toString of the page's.
    try {
      const t = e.raw && e.raw.messageType;
      type = typeof t === 'object' && t !== null ? 'object' : typeof t === 'function' ? 'function' : '' + t;
    } catch {}
    return recordText(e, '"messageType":' + stringify(type) + ',"unserialisable":true');
  };
  const build = (e) => {
    const m = e.raw;
    if (e.kind === 'record') {
      if (typeof m !== 'object' || m === null || isArray(m)) return fallback(e);
      return recordText(e, body(m));
    }
    const value = ser(m);
    if (value === undefined) return undefined;
    const json = '{' + stamp(e) + ',"value":' + value + (e.pre ? ',"preexisting":true' : '') + '}';
    append(pushes, parse(json));
    return '{"kind":"dataLayer","value":' + json + '}';
  };
  // Queue an item with its number, time and URL, copied now if the stack allows and later if not.
  // A push with so little stack left that even this fails takes a spare entry in the caller.
  const item = (kind, raw, pre) => {
    const e = create(null);
    e.seq = -1;
    e.kind = kind;
    e.raw = raw;
    e.pre = pre;
    e.at = apply(now, Date, []);
    e.url = loc.href;
    lastAt = e.at;
    lastUrl = e.url;
    e.built = false;
    e.text = undefined;
    try {
      e.text = build(e);
      e.built = true;
      e.raw = undefined;
    } catch (err) {
      // Only a stack overflow is worth copying again from a fresh stack. A cycle, a BigInt or a
      // getter that throws would fail again, so such a record keeps only its type, now.
      let overflow = false;
      try { overflow = getProto(err) === rangeErrorProto; } catch {}
      if (!overflow) {
        try {
          e.text = fallback(e);
          e.built = true;
          e.raw = undefined;
        } catch {}
      }
    }
    try {
      enqueue(e);
    } catch {
      // Too little stack to call enqueue: queue it here, unless enqueue got that far.
      if (e.seq === -1) {
        if (tail - head < ${MAX_HELD}) { e.seq = nextSeq++; queue[tail++] = e; } else dropped++;
      }
    }
  };

  const record = (m) => {
    try {
      item('record', m, false);
    } catch {
      // No stack even to call item: take a spare entry, calling nothing. Its time and URL are those
      // of the last item queued before it, so it can look earlier than it was, never later.
      if (spareCount > 0 && tail - head < ${MAX_HELD}) {
        const e = spares[--spareCount];
        e.seq = nextSeq++; e.kind = 'record'; e.raw = m; e.pre = false;
        e.at = lastAt; e.url = lastUrl; e.built = false; e.text = undefined;
        queue[tail++] = e;
      } else dropped++;
    }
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
      item('dataLayer', it, preexisting);
    } catch {
      // As in record: a spare entry, with the time and URL of the last item queued before it.
      if (spareCount > 0 && tail - head < ${MAX_HELD}) {
        const e = spares[--spareCount];
        e.seq = nextSeq++; e.kind = 'dataLayer'; e.raw = it; e.pre = preexisting;
        e.at = lastAt; e.url = lastUrl; e.built = false; e.text = undefined;
        queue[tail++] = e;
      } else dropped++;
    }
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
 * arrives on that node to Node, marking the node once its binding call has returned. Its `ping`
 * asks the main-world half to answer through the node, with how many items it still holds and how
 * many it dropped (or null when nothing answers), which is how Node checks that the two still
 * reach each other in a frame. Node, not this script, decides whether a document was set up after
 * its own scripts ran: a page can make its document look as if it were still loading.
 */
export function isolatedChannelScript(names: ChannelNames): string {
  return `(() => {
  const TOKEN = ${JSON.stringify(names.rendezvous)};
  const ITEM = ${JSON.stringify(names.item)};
  const HELLO = ${JSON.stringify(names.hello)};
  const PING = ${JSON.stringify(names.ping)};
  const PONG = ${JSON.stringify(names.pong)};
  const ACK = ${JSON.stringify(names.ack)};
  const BINDING = ${JSON.stringify(names.binding)};
  const STATE = ${JSON.stringify(CHANNEL_STATE)};
  if (globalThis[STATE]) return;
  let node = null;
  for (const c of document.childNodes) if (c.nodeType === 8 && c.data === TOKEN) node = c;
  const found = node !== null;
  if (found) node.remove();
  else node = document.createComment(TOKEN);
  const state = { connected: found };
  globalThis[STATE] = state;
  node.addEventListener(ITEM, () => {
    const text = node.data;
    try {
      globalThis[BINDING](text);
      node.data = ACK;
    } catch {}
  });
  node.addEventListener(HELLO, () => { state.connected = true; });
  state.ping = () => {
    if (node.ownerDocument !== document) document.adoptNode(node);
    let answer = null;
    const onPong = () => { answer = node.data; };
    node.addEventListener(PONG, onPong);
    node.dispatchEvent(new Event(PING));
    node.removeEventListener(PONG, onPong);
    return answer;
  };
  // Putting the node in the document can run the main-world half at once, inside appendChild, so
  // it goes there only now that every listener is on it.
  if (found) node.dispatchEvent(new Event(HELLO));
  else document.appendChild(node);
})()`
}
