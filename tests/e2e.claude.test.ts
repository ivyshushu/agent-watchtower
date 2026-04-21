/**
 * E2E test: real Claude API session through the Watchtower proxy.
 *
 * Requires ANTHROPIC_API_KEY to be set. Skipped automatically when absent.
 *
 * Run explicitly:
 *   ANTHROPIC_API_KEY=sk-... npm test -- --testPathPattern=e2e.claude
 */

import http from 'http'
import { createProxyServer } from '../src/proxy'
import { createServer } from '../src/server'
import { SessionStore } from '../src/store'
import type { Session } from '../src/types'

const API_KEY = process.env.ANTHROPIC_API_KEY
const RUN_E2E = Boolean(API_KEY)

function startOnRandomPort(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as { port: number }).port)
    })
  })
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()))
}

/** Wait until a store update satisfies the predicate, or timeout. */
function waitFor(
  store: SessionStore,
  predicate: (s: Session) => boolean,
  timeoutMs = 30_000
): Promise<Session> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('waitFor timed out')),
      timeoutMs
    )
    const handler = (s: Session) => {
      if (predicate(s)) {
        clearTimeout(timer)
        store.off('update', handler)
        resolve(s)
      }
    }
    store.on('update', handler)
    // Also check current state immediately
    for (const s of store.getAll()) {
      if (predicate(s)) {
        clearTimeout(timer)
        store.off('update', handler)
        resolve(s)
        return
      }
    }
  })
}

/** Send a minimal Claude messages request through the proxy. */
function sendClaudeRequest(proxyPort: number, sessionName: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 32,
      messages: [{ role: 'user', content: 'Reply with the single word: pong' }],
    })

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: proxyPort,
        path: '/v1/messages',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'x-api-key': API_KEY!,
          'anthropic-version': '2023-06-01',
          'x-watchtower-session': sessionName,
          'user-agent': 'claude-code/test',
        },
      },
      (res) => {
        let data = ''
        res.on('data', (chunk: Buffer) => (data += chunk.toString()))
        res.on('end', () => resolve(data))
      }
    )
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

const describeE2E = RUN_E2E ? describe : describe.skip

describeE2E('E2E: Claude session through Watchtower proxy', () => {
  let store: SessionStore
  let proxyServer: http.Server
  let appServer: http.Server
  let proxyPort: number
  let appPort: number

  beforeAll(async () => {
    store = new SessionStore()

    // Proxy forwards to real Anthropic API (resolved via user-agent header)
    proxyServer = createProxyServer(store)
    proxyPort = await startOnRandomPort(proxyServer)

    // Express server for /api/sessions and SSE
    const app = createServer(store)
    appServer = app.listen(0, '127.0.0.1') as http.Server
    appPort = await new Promise((r) => appServer.on('listening', () => {
      r((appServer.address() as { port: number }).port)
    }))
  })

  afterAll(async () => {
    await closeServer(proxyServer)
    await closeServer(appServer)
    store.removeAllListeners()
  })

  it('creates a session in the store when request is received', async () => {
    void sendClaudeRequest(proxyPort, 'e2e-session-1')

    const session = await waitFor(store, (s) => s.id === 'e2e-session-1')
    expect(session.agent).toBe('claude')
    expect(session.latestPrompt).toBe('Reply with the single word: pong')
    expect(session.status).toBe('working')
  }, 15_000)

  it('transitions session to done after response completes', async () => {
    void sendClaudeRequest(proxyPort, 'e2e-session-2')

    // Wait for working → then done (after 10s idle timeout)
    const session = await waitFor(
      store,
      (s) => s.id === 'e2e-session-2' && s.status === 'done',
      25_000
    )
    expect(session.status).toBe('done')
  }, 30_000)

  it('captures token usage from the API response', async () => {
    void sendClaudeRequest(proxyPort, 'e2e-session-3')

    const session = await waitFor(
      store,
      (s) => s.id === 'e2e-session-3' && s.tokenUsage !== undefined,
      15_000
    )
    expect(session.tokenUsage?.input).toBeGreaterThan(0)
    expect(session.tokenUsage?.output).toBeGreaterThan(0)
  }, 20_000)

  it('exposes session via GET /api/sessions', async () => {
    void sendClaudeRequest(proxyPort, 'e2e-session-4')
    await waitFor(store, (s) => s.id === 'e2e-session-4')

    const res = await new Promise<string>((resolve, reject) => {
      http.get(`http://127.0.0.1:${appPort}/api/sessions`, (r) => {
        let data = ''
        r.on('data', (c: Buffer) => (data += c.toString()))
        r.on('end', () => resolve(data))
      }).on('error', reject)
    })

    const sessions: Session[] = JSON.parse(res)
    const found = sessions.find((s) => s.id === 'e2e-session-4')
    expect(found).toBeDefined()
    expect(found?.latestPrompt).toBe('Reply with the single word: pong')
  }, 15_000)

  it('broadcasts SSE update when session state changes', async () => {
    // Subscribe to SSE before triggering the request
    const sseData = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SSE timeout')), 15_000)
      let buffer = ''

      const req = http.get(
        `http://127.0.0.1:${appPort}/api/events`,
        (res) => {
          res.on('data', (chunk: Buffer) => {
            buffer += chunk.toString()
            if (buffer.includes('e2e-session-5')) {
              clearTimeout(timer)
              req.destroy()
              resolve(buffer)
            }
          })
        }
      )
      req.on('error', () => { clearTimeout(timer); reject(new Error('SSE connection error')) })

      // Send request after SSE is subscribed
      setTimeout(() => void sendClaudeRequest(proxyPort, 'e2e-session-5'), 100)
    })

    expect(sseData).toContain('e2e-session-5')
    expect(sseData).toContain('event: update')
  }, 20_000)
})
