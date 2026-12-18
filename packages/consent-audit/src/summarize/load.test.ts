import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ConsentAuditReport } from '../types'
import {
  acceptReport,
  bareSessionReport,
  declineReport,
  gpcReport,
  noneReport,
} from './fixtures/reports'
import { evidenceDirOf, loadReports, orderReports, parseReport, type LoadedReport } from './load'

const item = (file: string, report: ConsentAuditReport): LoadedReport => ({
  file,
  path: `/r/${file}`,
  report,
})

describe('parseReport', () => {
  it('reads a run report through the schema', () => {
    expect(parseReport('a.json', JSON.stringify(declineReport()))).toEqual(declineReport())
  })

  it('refuses a bare gtm-preview SessionReport and says to run it through consent-audit run', () => {
    expect(() => parseReport('s.json', JSON.stringify(bareSessionReport()))).toThrow(
      /s\.json is a gtm-preview session report.*Run the scenario through consent-audit run/,
    )
  })

  it('refuses text that is not JSON', () => {
    expect(() => parseReport('x.json', 'nope')).toThrow(/x\.json is not JSON/)
  })

  it('refuses a report the schema does not take, naming what is wrong', () => {
    const broken = { ...declineReport(), startedAt: '2026-12-17T15:54:03' }
    expect(() => parseReport('b.json', JSON.stringify(broken))).toThrow(
      /b\.json is not a consent-audit run report \(startedAt: /,
    )
  })
})

describe('orderReports', () => {
  it('orders sections none, accept, decline, gpc whatever the command line order', () => {
    const ordered = orderReports([
      item('g.json', gpcReport()),
      item('d.json', declineReport()),
      item('n.json', noneReport()),
      item('a.json', acceptReport()),
    ])
    expect(ordered.map((i) => i.report.consent.path)).toEqual(['none', 'accept', 'decline', 'gpc'])
  })

  it('refuses two reports on one path, naming both files', () => {
    expect(() =>
      orderReports([
        item('first.json', declineReport()),
        item('n.json', noneReport()),
        item('second.json', declineReport()),
      ]),
    ).toThrow(/first\.json and second\.json are both runs of the decline consent path/)
  })

  it('refuses runs of different containers, environments or sites', () => {
    const other = { ...gpcReport(), container: 'GTM-OTHER' }
    expect(() => orderReports([item('a.json', noneReport()), item('b.json', other)])).toThrow(
      /a\.json and b\.json are runs of different containers \(GTM-FIXTURE and GTM-OTHER\)/,
    )
    const env = { ...gpcReport(), environment: 1 }
    expect(() => orderReports([item('a.json', noneReport()), item('b.json', env)])).toThrow(
      /different environments/,
    )
    const site = {
      ...gpcReport(),
      site: { startUrl: 'https://other.example/', origin: 'https://other.example' },
    }
    expect(() => orderReports([item('a.json', noneReport()), item('b.json', site)])).toThrow(
      /different sites/,
    )
  })
})

describe('loadReports and evidenceDirOf', () => {
  it('reads files relative to the working directory and resolves evidence against the report', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'summarize-load-'))
    await writeFile(join(dir, 'decline.report.json'), JSON.stringify(declineReport()))
    const [loaded] = await loadReports(['decline.report.json'], dir)
    expect(loaded!.path).toBe(join(dir, 'decline.report.json'))
    expect(evidenceDirOf(loaded!)).toBe(join(dir, 'decline'))
  })

  it('says which file it could not read', async () => {
    await expect(loadReports(['missing.json'], tmpdir())).rejects.toThrow(
      /cannot read missing\.json/,
    )
  })
})
