import type { RawRecord } from './debug-queue'

/** Every debug record of a session in arrival order, across page loads. */
export class RecordStream {
  readonly records: RawRecord[] = []
  private readonly listeners = new Set<(record: RawRecord) => void>()

  push(record: RawRecord): void {
    this.records.push(record)
    for (const listener of this.listeners) listener(record)
  }

  /** Call `listener` with every record from now on. Returns the function that stops it. */
  subscribe(listener: (record: RawRecord) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

/**
 * Start `action` and resolve with the first record captured after it began that `predicate`
 * accepts. Taking the action as an argument puts the cut-off before it, so a record the page
 * pushed while loading does not count and one pushed inside a click handler does. Records reach
 * Node as they happen, so the action may navigate. Resolves once the action has finished too,
 * so its failure is never lost; the timeout covers both. Each record's `capturedAt` comes from
 * the page's clock and is compared with Node's, so a page clock set in the past hides every record.
 */
export async function waitForRecord(
  stream: Pick<RecordStream, 'subscribe'>,
  predicate: (record: RawRecord) => boolean,
  action: () => unknown,
  timeoutMs = 10_000,
): Promise<RawRecord> {
  const startedAt = Date.now()
  let found: RawRecord | undefined
  let unsubscribe = () => {}
  let timer: NodeJS.Timeout | undefined
  try {
    const match = new Promise<RawRecord>((resolve, reject) => {
      unsubscribe = stream.subscribe((record) => {
        // A record captured earlier can still be on its way to Node when the action begins.
        if (found || record.capturedAt < startedAt) return
        try {
          if (!predicate(record)) return
        } catch (err) {
          reject(err)
          return
        }
        found = record
        resolve(record)
      })
    })
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              found
                ? `GTM reported the record waited for, but the action did not finish within ${timeoutMs}ms`
                : `GTM reported no matching record within ${timeoutMs}ms of the action starting`,
            ),
          ),
        timeoutMs,
      )
    })
    const acted = (async () => {
      await action()
    })()
    const [record] = await Promise.race([Promise.all([match, acted]), timeout])
    return record
  } finally {
    clearTimeout(timer)
    unsubscribe()
  }
}
