import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as lib from '../src/lib'
import * as reportTypes from '../src/report/types'
import * as scenarioSchema from '../src/scenario/schema'

const packageDir = fileURLToPath(new URL('..', import.meta.url))

describe('library entry', () => {
  it('exports the session runner, the scenario loader and every report schema', () => {
    for (const name of ['runSession', 'ContainerLoadError', 'loadScenario', 'buildReport']) {
      expect(lib).toHaveProperty(name, expect.any(Function))
    }
    expect(lib).toMatchObject({ ...scenarioSchema })
    expect(lib).toMatchObject({ ...reportTypes })
  })

  // `pnpm verify` at the workspace root builds before it tests, so this runs there and in CI.
  it.skipIf(!existsSync(`${packageDir}/dist/lib.js`))(
    'resolves by package name through the exports map, without running the CLI',
    () => {
      const script = `import * as lib from '@anthnyalxndr/gtm-preview/lib'
        console.log(JSON.stringify(Object.keys(lib)))`
      const out = execFileSync('node', ['--input-type=module', '-e', script], {
        cwd: packageDir,
        encoding: 'utf8',
      })
      expect((JSON.parse(out) as string[]).sort()).toEqual(Object.keys(lib).sort())
    },
  )
})
