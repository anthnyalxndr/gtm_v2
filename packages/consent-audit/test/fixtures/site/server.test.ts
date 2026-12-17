import { createServer } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { startFixtureSite, type FixtureSite } from './server'

describe('startFixtureSite', () => {
  const sites: FixtureSite[] = []
  const saved = process.env.PORT
  afterEach(async () => {
    await Promise.all(sites.splice(0).map((s) => s.close()))
    if (saved === undefined) delete process.env.PORT
    else process.env.PORT = saved
  })

  it('takes a free port whatever PORT the shell sets, so two suites never collide', async () => {
    process.env.PORT = '4174'
    sites.push(await startFixtureSite(), await startFixtureSite())
    const [a, b] = sites.map((s) => new URL(s.baseUrl).port)
    expect(a).not.toBe(b)
    const html = await (await fetch(sites[0]!.baseUrl + '/')).text()
    expect(html).toContain('GTM-FIXTURE')
    expect(html).not.toContain('__GTM_ID__')
  })

  it('rejects, rather than crashing the process, when the port it is given is taken', async () => {
    const blocker = createServer()
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r))
    const address = blocker.address()
    const port = typeof address === 'object' && address ? address.port : 0
    try {
      await expect(startFixtureSite('GTM-FIXTURE', port)).rejects.toThrow(/EADDRINUSE/)
    } finally {
      await new Promise((r) => blocker.close(r))
    }
  })
})
