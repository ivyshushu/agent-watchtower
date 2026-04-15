import http from 'http'
import httpProxy from 'http-proxy'
import type { IncomingMessage, ServerResponse } from 'http'
import type { AgentType, AgentStatus } from './types'
import type { SessionStore } from './store'

const NEEDS_INPUT_TIMEOUT_MS = 10_000
const PROXY_PORT = 7701

// ---------------------------------------------------------------------------
// Pure logic — exported for unit tests
// ---------------------------------------------------------------------------

// NOTE: All payload parsing below assumes the Anthropic Messages API wire format.
// Supporting Codex (OpenAI) or Gemini would require per-agent format adapters
// before these functions are called. Until then, only Claude traffic is parsed
// correctly — other agents will show up in the dashboard but with no prompt or
// status detail.

export function extractUserPrompt(body: Record<string, unknown>): string | null {
  const messages = body.messages
  if (!Array.isArray(messages) || messages.length === 0) return null

  const userMessages = messages.filter(
    (m: unknown) => typeof m === 'object' && m !== null && (m as Record<string, unknown>).role === 'user'
  )
  if (userMessages.length === 0) return null

  const last = userMessages[userMessages.length - 1] as Record<string, unknown>
  const content = last.content

  if (typeof content === 'string') return content

  if (Array.isArray(content)) {
    return content
      .filter((c: unknown) => typeof c === 'object' && c !== null && (c as Record<string, unknown>).type === 'text')
      .map((c: unknown) => ((c as Record<string, unknown>).text as string) ?? '')
      .join('')
  }

  return null
}

export function extractTokenUsage(
  body: Record<string, unknown>
): { input: number; output: number } | null {
  const usage = body.usage as Record<string, unknown> | undefined
  if (!usage) return null

  // Anthropic Messages API format only
  if (typeof usage.input_tokens === 'number' && typeof usage.output_tokens === 'number') {
    return { input: usage.input_tokens, output: usage.output_tokens }
  }

  return null
}

// Only Claude is actively supported. Codex and Gemini are detected for display
// purposes only — their traffic is forwarded transparently but prompt extraction
// and status detection will not work until format adapters are added.
export function detectAgentType(req: Partial<IncomingMessage>): AgentType {
  const ua = (req.headers?.['user-agent'] ?? '').toLowerCase()
  if (ua.includes('claude')) return 'claude'
  if (ua.includes('codex')) return 'codex'
  if (ua.includes('gemini')) return 'gemini'
  return 'unknown'
}

export function resolveSessionId(
  req: Partial<IncomingMessage>,
  fingerprint: string
): string {
  const header = req.headers?.['x-watchtower-session']
  if (typeof header === 'string' && header.trim()) {
    return header.trim()
  }
  return fingerprint
}

export type LastContentType = 'text' | 'tool_use'

export function classifyLastContent(chunks: Record<string, unknown>[]): LastContentType {
  const starts = chunks.filter((c) => c.type === 'content_block_start')
  if (starts.length === 0) return 'text'

  const last = starts[starts.length - 1]
  const block = last.content_block as Record<string, unknown> | undefined
  return block?.type === 'tool_use' ? 'tool_use' : 'text'
}

// ---------------------------------------------------------------------------
// Proxy server
// ---------------------------------------------------------------------------

interface ProxySession {
  sessionId: string
  chunks: Record<string, unknown>[]
  needsInputTimer: ReturnType<typeof setTimeout> | null
}

function buildFingerprint(req: IncomingMessage): string {
  return `${req.headers['user-agent'] ?? 'unknown'}-${req.socket.remotePort ?? 0}`
}

function collectBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

export function createProxyServer(store: SessionStore, upstreamBase: string): http.Server {
  const proxy = httpProxy.createProxyServer({ changeOrigin: true, selfHandleResponse: false })

  proxy.on('error', (err, _req, res) => {
    const serverRes = res as ServerResponse
    if (!serverRes.headersSent) {
      serverRes.writeHead(502)
    }
    serverRes.end(JSON.stringify({ error: 'proxy error', message: err.message }))
  })

  const activeSessions = new Map<string, ProxySession>()

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const fingerprint = buildFingerprint(req)
    const sessionId = resolveSessionId(req, fingerprint)
    const now = Date.now()

    // Read and re-inject body so http-proxy can forward it
    const rawBody = await collectBody(req)
    const body = parseJsonSafe(rawBody.toString('utf8'))

    // Ensure session exists in store
    if (!store.get(sessionId)) {
      store.upsert({
        id: sessionId,
        name: sessionId,
        agent: detectAgentType(req),
        status: 'working',
        latestPrompt: null,
        git: null,
        startedAt: now,
        statusChangedAt: now,
        lastRequestAt: now,
        lastResponseAt: now,
      })
    } else {
      store.patch(sessionId, { lastRequestAt: now })
      store.setStatus(sessionId, 'working')
    }

    // Extract and store latest user prompt
    const prompt = extractUserPrompt(body)
    if (prompt) {
      store.patch(sessionId, { latestPrompt: prompt })
    }

    // Cancel any pending needs_input timer (new request arrived)
    const active = activeSessions.get(sessionId)
    if (active?.needsInputTimer) {
      clearTimeout(active.needsInputTimer)
    }

    const proxySession: ProxySession = {
      sessionId,
      chunks: [],
      needsInputTimer: null,
    }
    activeSessions.set(sessionId, proxySession)

    // Intercept response to track streaming chunks
    const originalWrite = res.write.bind(res)
    const originalEnd = res.end.bind(res)

    res.write = function (chunk: unknown, ...args: unknown[]): boolean {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      // SSE lines: "data: {...}"
      const lines = text.split('\n').filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
      for (const line of lines) {
        const parsed = parseJsonSafe(line.slice(6))
        if (Object.keys(parsed).length > 0) {
          proxySession.chunks.push(parsed)
        }
      }
      return (originalWrite as (...a: unknown[]) => boolean)(chunk, ...args)
    } as typeof res.write

    res.end = function (chunk?: unknown, ...args: unknown[]): ServerResponse {
      const responseAt = Date.now()
      store.patch(sessionId, { lastResponseAt: responseAt })

      // Check for error status
      if (res.statusCode >= 400) {
        store.setStatus(sessionId, 'error')
        activeSessions.delete(sessionId)
        return (originalEnd as (...a: unknown[]) => ServerResponse)(chunk, ...args)
      }

      // Classify last content to determine next status
      const lastType = classifyLastContent(proxySession.chunks)

      // Extract token usage from accumulated chunks
      for (const c of proxySession.chunks) {
        const usage = extractTokenUsage(c)
        if (usage) {
          store.patch(sessionId, { tokenUsage: usage })
          break
        }
      }

      // Schedule needs_input or done transition
      proxySession.needsInputTimer = setTimeout(() => {
        const nextStatus: AgentStatus = lastType === 'tool_use' ? 'needs_input' : 'done'
        store.setStatus(sessionId, nextStatus)
        activeSessions.delete(sessionId)
      }, NEEDS_INPUT_TIMEOUT_MS)

      return (originalEnd as (...a: unknown[]) => ServerResponse)(chunk, ...args)
    } as typeof res.end

    // Re-inject body into request for forwarding
    const reqWithBody = Object.assign(req, {
      _body: rawBody,
    })

    proxy.web(reqWithBody, res, { target: upstreamBase })
  })

  return server
}

export function startProxy(store: SessionStore, upstreamBase = 'https://api.anthropic.com'): http.Server {
  const server = createProxyServer(store, upstreamBase)
  server.listen(PROXY_PORT)
  return server
}
