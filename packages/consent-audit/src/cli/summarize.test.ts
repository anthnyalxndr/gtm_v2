import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  bareSessionReport,
  declineReport,
  gpcReport,
  noneReport,
} from '../summarize/fixtures/reports'
import { main, type Io } from './main'

async function workspace() {
  const cwd = await mkdtemp(join(tmpdir(), 'summarize-cli-'))
  const out: string[] = []
  const err: string[] = []
  const io: Io = {
    env: {},
    cwd,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  }
  const put = async (path: string, value: unknown) => {
    await mkdir(join(cwd, path, '..'), { recursive: true })
    await writeFile(join(cwd, path), JSON.stringify(value))
  }
  return { cwd, io, out, err, put }
}

describe('consent-audit summarize', () => {
  it('writes one statement to --out with sections in path order, and exits 0', async () => {
    const { cwd, io, out, put } = await workspace()
    await put('runs/gpc.report.json', gpcReport())
    await put('runs/none.report.json', noneReport())
    const code = await main(
      ['summarize', 'runs/gpc.report.json', 'runs/none.report.json', '--out', 'statement.md'],
      io,
    )
    expect(code).toBe(0)
    expect(out).toEqual([`statement written to ${join(cwd, 'statement.md')}`])
    const text = await readFile(join(cwd, 'statement.md'), 'utf8')
    expect(text.indexOf('## No choice made')).toBeLessThan(
      text.indexOf('## Global Privacy Control sent'),
    )
  })

  it('names the reports and their bundles relative to the statement, resolving each bundle against its report', async () => {
    const { cwd, io, put } = await workspace()
    await put('runs/decline.report.json', declineReport())
    await main(['summarize', 'runs/decline.report.json', '--out', 'out/statement.md'], io)
    const text = await readFile(join(cwd, 'out/statement.md'), 'utf8')
    expect(text).toContain('- Report: `../runs/decline.report.json`')
    expect(text).toContain('The evidence bundle is in the folder `../runs/decline`.')
  })

  it('prints the statement when there is no --out, with paths relative to the working directory', async () => {
    const { io, out, put } = await workspace()
    await put('runs/decline.report.json', declineReport())
    expect(await main(['summarize', 'runs/decline.report.json'], io)).toBe(0)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/^# Consent statement for https:\/\/shop\.example\.com\n/)
    expect(out[0]).toContain('The evidence bundle is in the folder `runs/decline`.')
  })

  it('refuses a bare SessionReport with exit 2, saying to run it through consent-audit run', async () => {
    const { io, err, put } = await workspace()
    await put('session.json', bareSessionReport())
    expect(await main(['summarize', 'session.json'], io)).toBe(2)
    expect(err.join('\n')).toMatch(
      /session\.json is a gtm-preview session report.*Run the scenario through consent-audit run/,
    )
  })

  it('refuses two reports on one path with exit 2, naming both files', async () => {
    const { io, err, put } = await workspace()
    await put('a.json', declineReport())
    await put('b.json', declineReport())
    expect(await main(['summarize', 'a.json', 'b.json'], io)).toBe(2)
    expect(err.join('\n')).toContain('a.json and b.json are both runs of the decline consent path')
  })

  it('refuses an --out that would overwrite one of the reports', async () => {
    const { io, err, put } = await workspace()
    await put('a.json', declineReport())
    expect(await main(['summarize', 'a.json', '--out', 'a.json'], io)).toBe(2)
    expect(err.join('\n')).toContain('--out would overwrite the report a.json')
  })

  it("refuses an --out inside a report's evidence folder", async () => {
    const { io, err, put } = await workspace()
    await put('runs/decline.report.json', declineReport())
    expect(
      await main(['summarize', 'runs/decline.report.json', '--out', 'runs/decline/s.md'], io),
    ).toBe(2)
    expect(err.join('\n')).toContain(
      '--out is inside the evidence folder of runs/decline.report.json',
    )
  })

  it('refuses an --out that names a report in another case on a case-insensitive disk', async (ctx) => {
    const { cwd, io, err, put } = await workspace()
    await put('a.json', declineReport())
    // On a case-sensitive disk A.json is another file, so there is nothing to check.
    if (!existsSync(join(cwd, 'A.json'))) ctx.skip()
    expect(await main(['summarize', 'a.json', '--out', 'A.json'], io)).toBe(2)
    expect(err.join('\n')).toContain('--out would overwrite the report a.json')
  })

  it('shows the usage on a bad argument, with exit 2', async () => {
    const { io, err } = await workspace()
    expect(await main(['summarize'], io)).toBe(2)
    expect(err.join('\n')).toContain('consent-audit summarize <report.json>')
  })
})
