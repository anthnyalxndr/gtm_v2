import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { reportPathFor } from './main'

describe('reportPathFor', () => {
  it('puts the report beside the evidence directory, named after it', () => {
    expect(reportPathFor('/work/ev')).toBe(join('/work', 'ev.report.json'))
    expect(reportPathFor('/work/ev/')).toBe(join('/work', 'ev.report.json'))
  })

  it('names the folder, not ".", for an evidence directory given as the current one', () => {
    // main resolves --evidence against the working directory before it asks.
    expect(reportPathFor(join('/work/ev', '.'))).toBe(join('/work', 'ev.report.json'))
    expect(reportPathFor('/work/ev/sub/..')).toBe(join('/work', 'ev.report.json'))
  })

  it('keeps a path the caller gave', () => {
    expect(reportPathFor('/work/ev', '/elsewhere/r.json')).toBe('/elsewhere/r.json')
  })
})
