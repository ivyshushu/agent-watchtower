import http from 'http'
import { createProxyServer } from '../src/proxy'
import { SessionStore } from '../src/store'

/**
 * Minimal upstream HTTP server to act as the API target.
 * Returns configurable status + body for each test.
 */
function createUpstream(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      resolve({ server, url: `http://127.0.0.1:${addr.port}` })
    })
  })
}

function startProxy(store: SessionStore, upstreamUrl: string): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve) => {
    const server = createProxyServer(store, upstreamUrl)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      resolve({ server, port: addr.port })
    })
  })
}

function postJson(port: number, path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        let data = ''
        res.on('data', (chunk: Buffer) => (data += chunk.toString()))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }))
      }
    )
    req.on('error', reject)
    req.write(payload)
    req.end()
  })
}

describe('proxy integration', () => {
  let upstream: { server: http.Server; url: string }
  let proxyServer: { server: http.Server; port: number }
  let store: SessionStore

  afterEach(async () => {
    await new Promise<void>((r) => proxyServer.server.close(() => r()))
    await new Promise<void>((r) => upstream.server.close(() => r()))
    store.removeAllListeners()
  })

  it('forwards request to upstream and creates session as working', async () => {
    upstream = await createUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'msg_1', type: 'message' }))
    })

    store = new SessionStore()
    proxyServer = await startProxy(store, upstream.url)

    const body = {
      messages: [{ role: 'user', content: 'Hello proxy' }],
    }
    const res = await postJson(proxyServer.port, '/v1/messages', body, {
      'x-watchtower-session': 'integration-test',
    })

    expect(res.status).toBe(200)
    const session = store.get('integration-test')
    expect(session).toBeDefined()
    expect(session?.latestPrompt).toBe('Hello proxy')
    expect(session?.agent).toBe('unknown')
  })

  it('sets status to error on 4xx upstream response', async () => {
    upstream = await createUpstream((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { type: 'rate_limit_error' } }))
    })

    store = new SessionStore()
    proxyServer = await startProxy(store, upstream.url)

    await postJson(proxyServer.port, '/v1/messages', { messages: [] }, {
      'x-watchtower-session': 'error-session',
    })

    const session = store.get('error-session')
    expect(session?.status).toBe('error')
  })

  it('detects claude agent type from user-agent header', async () => {
    upstream = await createUpstream((_req, res) => {
      res.writeHead(200)
      res.end('{}')
    })

    store = new SessionStore()
    proxyServer = await startProxy(store, upstream.url)

    await postJson(proxyServer.port, '/v1/messages', { messages: [] }, {
      'x-watchtower-session': 'claude-session',
      'user-agent': 'claude-code/1.2.3',
    })

    expect(store.get('claude-session')?.agent).toBe('claude')
  })

  it('updates existing session on second request', async () => {
    upstream = await createUpstream((_req, res) => {
      res.writeHead(200)
      res.end('{}')
    })

    store = new SessionStore()
    proxyServer = await startProxy(store, upstream.url)

    const headers = { 'x-watchtower-session': 'repeat-session' }
    await postJson(proxyServer.port, '/v1/messages', {
      messages: [{ role: 'user', content: 'First prompt' }],
    }, headers)

    await postJson(proxyServer.port, '/v1/messages', {
      messages: [{ role: 'user', content: 'Second prompt' }],
    }, headers)

    expect(store.get('repeat-session')?.latestPrompt).toBe('Second prompt')
  })

  it('extracts token usage from upstream response body', async () => {
    const responseBody = JSON.stringify({
      usage: { input_tokens: 42, output_tokens: 99 },
    })

    upstream = await createUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      // Write as SSE-style data line so the proxy intercepts it
      res.write(`data: ${responseBody}\n\n`)
      res.end()
    })

    store = new SessionStore()
    proxyServer = await startProxy(store, upstream.url)

    await postJson(proxyServer.port, '/v1/messages', { messages: [] }, {
      'x-watchtower-session': 'token-session',
    })

    expect(store.get('token-session')?.tokenUsage).toEqual({ input: 42, output: 99 })
  })
})
