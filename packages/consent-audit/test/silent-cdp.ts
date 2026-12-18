import type { BrowserContext } from 'playwright'

/**
 * Make every CDP session the context opens from now on leave `method` unanswered while `silent()`
 * is true, as a paused or busy frame would. Other commands go through.
 */
export function silenceCdp(context: BrowserContext, method: string, silent = () => true): void {
  const open = context.newCDPSession.bind(context)
  context.newCDPSession = async (target) => {
    const session = await open(target)
    const send = session.send.bind(session) as (m: string, p?: object) => Promise<unknown>
    ;(session as unknown as { send: typeof send }).send = (m, p) =>
      m === method && silent() ? new Promise(() => {}) : send(m, p)
    return session
  }
}
