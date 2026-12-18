import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))

export interface FixtureSite {
  baseUrl: string
  /** Every request the server received, in order, query string dropped. */
  requests: { path: string; headers: IncomingHttpHeaders }[]
  close: () => Promise<void>
}

/**
 * Serve the fixture pages with the container id substituted in. Tests take a free port (`0`), so
 * two suites never collide and a `PORT` in the shell changes nothing; `pnpm fixture` names one.
 */
export async function startFixtureSite(
  containerId = 'GTM-FIXTURE',
  port = 0,
): Promise<FixtureSite> {
  const requests: FixtureSite['requests'] = []
  const server: Server = createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/'
    requests.push({ path, headers: req.headers })
    const file = path === '/' ? 'index.html' : path.replace(/^\//, '')
    try {
      const html = await readFile(join(root, file), 'utf8')
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html.replaceAll('__GTM_ID__', containerId))
    } catch {
      res.writeHead(404)
      res.end('not found')
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fixture server did not bind a port')
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  }
}
