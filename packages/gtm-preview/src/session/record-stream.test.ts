import { describe, expect, it, vi } from 'vitest'
import type { RawRecord } from './debug-queue'
import { RecordStream, waitForRecord } from './record-stream'

const record = (eventName: string, capturedAt = Date.now()): RawRecord => ({
  messageType: 'EVENT_STARTED',
  key: { eventName },
  capturedAt,
})
const named = (eventName: string) => (r: RawRecord) => r.key?.eventName === eventName

describe('RecordStream', () => {
  it('keeps every record in order and stops calling a listener that left', () => {
    const stream = new RecordStream()
    const seen: string[] = []
    const stop = stream.subscribe((r) => seen.push(r.key!.eventName!))
    stream.push(record('a'))
    stop()
    stream.push(record('b'))
    expect(seen).toEqual(['a'])
    expect(stream.records.map((r) => r.key?.eventName)).toEqual(['a', 'b'])
  })
})

describe('waitForRecord', () => {
  it('resolves with the first match that came after the action began', async () => {
    const stream = new RecordStream()
    stream.push(record('done'))
    const late = record('done', Date.now() - 50)
    const first = record('done', Date.now() + 10)
    const found = await waitForRecord(stream, named('done'), () => {
      stream.push(late) // captured before the action, delivered during it
      stream.push(record('other'))
      stream.push(first)
      stream.push(record('done'))
    })
    expect(found).toBe(first)
  })

  it('accepts a record that arrives after the action has returned', async () => {
    const stream = new RecordStream()
    const found = await waitForRecord(stream, named('done'), () => {
      setTimeout(() => stream.push(record('done')), 20)
    })
    expect(found.key?.eventName).toBe('done')
  })

  it('waits for the action to finish even when the record came first', async () => {
    const stream = new RecordStream()
    let finished = false
    await waitForRecord(stream, named('done'), async () => {
      stream.push(record('done'))
      await new Promise((r) => setTimeout(r, 20))
      finished = true
    })
    expect(finished).toBe(true)
  })

  it('says in plain words that no record came, and stops listening', async () => {
    const stream = new RecordStream()
    const predicate = vi.fn(() => false)
    await expect(
      waitForRecord(stream, predicate, () => stream.push(record('other')), 30),
    ).rejects.toThrow('GTM reported no matching record within 30ms of the action starting')
    stream.push(record('other'))
    expect(predicate).toHaveBeenCalledTimes(1)
  })

  it('does not blame the record when the action is what hangs', async () => {
    const stream = new RecordStream()
    const hang = () => {
      stream.push(record('done'))
      return new Promise(() => {})
    }
    await expect(waitForRecord(stream, named('done'), hang, 30)).rejects.toThrow(
      'the action did not finish within 30ms',
    )
  })

  it('passes on an error from the action or the predicate', async () => {
    const stream = new RecordStream()
    const boom = new Error('boom')
    const fail = () => {
      throw boom
    }
    await expect(waitForRecord(stream, named('done'), fail)).rejects.toBe(boom)
    await expect(waitForRecord(stream, fail, () => stream.push(record('done')))).rejects.toBe(boom)
  })
})
