import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildTagAssistantExport } from '../src/export/tag-assistant'
import { buildReport } from '../src/report/parse-records'
import { parseScenario, resolveScenario, runnableFromEnv } from '../src/scenario/schema'
import type { ChannelNames } from '../src/session/debug-queue'
import { runSession } from '../src/session/run-session'
import { startFixtureSite, type FixtureSite } from './fixtures/site/server'

// Every name the record channel made in this process, so the test can look for each one.
const made = vi.hoisted(() => [] as ChannelNames[])
vi.mock('../src/session/debug-queue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/session/debug-queue')>()
  return {
    ...actual,
    newChannelNames: () => {
      const names = actual.newChannelNames()
      made.push(names)
      return names
    },
  }
})

const enabled = existsSync(chromium.executablePath())
const packageDir = fileURLToPath(new URL('..', import.meta.url))
// What a channel name looks like, for output from a process whose names this test cannot see.
const CHANNEL_NAME =
  /gtm-preview-(channel|rendezvous|item|hello|ping|pong|ack)-|__gtmPreviewChannel_|[0-9a-f]{24}/

describe.skipIf(!enabled)(
  'the record channel’s names (needs Chromium from `pnpm browsers`)',
  () => {
    let site: FixtureSite
    let dir: string
    beforeAll(async () => {
      site = await startFixtureSite()
      dir = await mkdtemp(join(tmpdir(), 'gtm-preview-no-leak-'))
    })
    afterAll(async () => {
      await site.close()
      await rm(dir, { recursive: true, force: true })
    })

    it('appear in no session, report, export or log line of the library', async () => {
      const lines: string[] = []
      const scenario = runnableFromEnv(
        resolveScenario(
          parseScenario({
            name: 'no-leak',
            startUrl: `${site.baseUrl}/hostile.html?attack=controller-drop`,
            container: { id: 'GTM-FIXTURE', environment: 2, authCodeEnv: 'UNUSED_CODE' },
            settleMs: 100,
          }),
          { UNUSED_CODE: 'unused-code' },
        ),
      )
      const raw = await runSession(scenario, {
        log: (line) => lines.push(line),
        afterLoad: (page) => page.click('#forge-queue'),
      })
      const report = buildReport(raw, {
        scenario: { name: scenario.name, startUrl: scenario.startUrl },
        container: scenario.container,
        hitPolicy: scenario.hits,
      })
      const exported = buildTagAssistantExport(raw, {
        containerId: scenario.container.id,
        environment: scenario.container.environment,
        authCode: scenario.authCode,
        includeAuth: true,
        startUrl: scenario.startUrl,
      })
      expect(raw.records.length).toBeGreaterThan(0)
      expect(made).toHaveLength(1)
      const everything = JSON.stringify({ raw, report, exported, lines })
      for (const name of Object.values(made[0]!)) expect(everything).not.toContain(name)
      expect(everything).not.toMatch(CHANNEL_NAME)
    }, 60_000)

    it('appear in no file the CLI writes and nothing it prints', async () => {
      const scenarioPath = join(dir, 'no-leak.json')
      await writeFile(
        scenarioPath,
        JSON.stringify({
          name: 'no-leak',
          startUrl: `${site.baseUrl}/hostile.html?attack=controller-drop`,
          container: { id: 'GTM-FIXTURE', environment: 2, authCodeEnv: 'UNUSED_CODE' },
          settleMs: 100,
        }),
      )
      const out = {
        report: join(dir, 'report.json'),
        raw: join(dir, 'raw.json'),
        ta: join(dir, 'ta.json'),
      }
      const args = ['src/index.ts', 'run', scenarioPath, '--out', out.report, '--raw', out.raw]
      args.push('--tag-assistant', out.ta)
      // The page loads no container, so the CLI exits 1 for a debug build that did not run.
      const { stdout, stderr } = await promisify(execFile)(
        join(packageDir, 'node_modules/.bin/tsx'),
        args,
        {
          cwd: packageDir,
          env: { ...process.env, UNUSED_CODE: 'unused-code' },
        },
      ).catch((err: { code?: number; stdout: string; stderr: string }) => {
        expect(err.code).toBe(1)
        return err
      })
      expect(stdout).toContain('report written to')
      expect(stderr).toContain('opening ')
      const files = await Promise.all(Object.values(out).map((path) => readFile(path, 'utf8')))
      expect(JSON.parse(files[1]!).records.length).toBeGreaterThan(0)
      for (const text of [stdout, stderr, ...files]) expect(text).not.toMatch(CHANNEL_NAME)
    }, 60_000)
  },
)
