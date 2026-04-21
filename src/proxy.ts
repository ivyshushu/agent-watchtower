import http from 'http'
import { execFile } from 'child_process'
import { Readable, pipeline } from 'stream'
import { createGunzip, createInflate, createBrotliDecompress } from 'zlib'
import httpProxy from 'http-proxy'
import type { IncomingMessage, ServerResponse } from 'http'
import type { Socket } from 'net'
import type { Transform } from 'stream'
import type { AgentType, AgentStatus, VendorConfig } from './types'
import type { SessionStore } from './store'
import { resolveVendor, VENDOR_REGISTRY } from './vendors'

const NEEDS_INPUT_TIMEOUT_MS = 10_000
const PROXY_PORT = 7701
const PID_SESSION_TTL_MS = 30 * 60 * 1000 // 30 min of inactivity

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
// PID-based session resolution
// ---------------------------------------------------------------------------

/** Look up the PID of the client process that owns the given source port.
 *
 * We filter to ESTABLISHED connections where the local port matches remotePort
 * (the client side of the connection to our proxy). This excludes the proxy's
 * own listening socket and server-side entry for the same connection.
 */
function lookupPid(remotePort: number): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      'lsof',
      ['-i', `TCP:${remotePort}`, '-n', '-P', '-F', 'pn', '-s', 'TCP:ESTABLISHED'],
      { timeout: 2000 },
      (err, stdout) => {
        if (err || !stdout) { resolve(null); return }
        // lsof -F pn outputs interleaved lines: "p<pid>" then "n<addr>"
        // We want the pid whose address shows :<remotePort>-> (client side, not server side)
        const lines = stdout.split('\n')
        let currentPid: number | null = null
        for (const line of lines) {
          if (line.startsWith('p')) {
            currentPid = parseInt(line.slice(1), 10)
          } else if (line.startsWith('n') && currentPid !== null) {
            // Client side looks like: [::1]:65379->[::1]:7701
            // Server side looks like: [::1]:7701->[::1]:65379
            // Match lines where the LOCAL port (before ->) is remotePort
            if (new RegExp(`:${remotePort}->`).test(line)) {
              resolve(currentPid)
              return
            }
          }
        }
        resolve(null)
      }
    )
  })
}

interface PidSessionEntry {
  sessionId: string
  lastSeenAt: number
}

// ---------------------------------------------------------------------------
// Proxy server
// ---------------------------------------------------------------------------

interface ProxySession {
  sessionId: string
  chunks: Record<string, unknown>[]
  needsInputTimer: ReturnType<typeof setTimeout> | null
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

export interface ProxyServerOptions {
  vendorOverrides?: ReadonlyArray<VendorConfig>
}

export function createProxyServer(store: SessionStore, options?: ProxyServerOptions): http.Server {
  const vendorRegistry = options?.vendorOverrides ?? VENDOR_REGISTRY
  // selfHandleResponse: true so we control piping and can intercept SSE chunks
  const proxy = httpProxy.createProxyServer({ changeOrigin: true, selfHandleResponse: true })

  proxy.on('error', (err, _req, res) => {
    const serverRes = res as ServerResponse
    if (!serverRes.headersSent) {
      serverRes.writeHead(502)
    }
    serverRes.end(JSON.stringify({ error: 'proxy error', message: err.message }))
  })

  proxy.on('proxyRes', (proxyRes, req, res) => {
    const serverRes = res as ServerResponse
    const incomingReq = req as IncomingMessage & { _watchtowerSessionId?: string; _watchtowerVendor?: VendorConfig }

    const sessionId = incomingReq._watchtowerSessionId
    const proxySession = sessionId ? activeSessions.get(sessionId) : undefined

    // Build a decompressor if the upstream used content-encoding
    const encoding = (proxyRes.headers['content-encoding'] ?? '').toLowerCase()
    let decompress: Transform | null = null
    if (encoding === 'gzip') decompress = createGunzip()
    else if (encoding === 'deflate') decompress = createInflate()
    else if (encoding === 'br') decompress = createBrotliDecompress()

    // Strip content-encoding — we're forwarding decompressed bytes to the client
    const headers = { ...proxyRes.headers }
    if (decompress) delete headers['content-encoding']
    serverRes.writeHead(proxyRes.statusCode ?? 200, headers)

    const onText = (text: string) => {
      if (!proxySession) return
      const lines = text.split('\n').filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
      for (const line of lines) {
        const parsed = parseJsonSafe(line.slice(6))
        if (Object.keys(parsed).length > 0) proxySession.chunks.push(parsed)
      }
    }

    const onEnd = () => {
      if (!sessionId) { serverRes.end(); return }

      store.patch(sessionId, { lastResponseAt: Date.now() })

      // Only treat error status codes as session errors when the request was
      // to a completion endpoint. Other paths (e.g. /v1/models, health checks)
      // can 404 on the upstream without meaning the agent session failed.
      const vendor = incomingReq._watchtowerVendor
      const isCompletionReq = vendor?.isCompletionRequest(incomingReq.url ?? '') ?? false

      if (isCompletionReq && (proxyRes.statusCode ?? 200) >= 400) {
        const code = proxyRes.statusCode ?? 0
        process.stdout.write(`[proxy] ${sessionId} → error (HTTP ${code})\n`)
        store.patch(sessionId, { status: 'error', statusChangedAt: Date.now(), errorCode: code })
        activeSessions.delete(sessionId)
      } else if (proxySession) {
        const lastType = vendor ? vendor.classifyLastContent(proxySession.chunks) : classifyLastContent(proxySession.chunks)
        process.stdout.write(`[proxy] ${sessionId} → response done, chunks=${proxySession.chunks.length}, lastType=${lastType}\n`)

        for (const c of proxySession.chunks) {
          const usage = vendor ? vendor.extractTokenUsage(c) : extractTokenUsage(c)
          if (usage) {
            process.stdout.write(`[proxy] ${sessionId} → tokens in=${usage.input} out=${usage.output}\n`)
            store.patch(sessionId, { tokenUsage: usage })
            break
          }
        }

        proxySession.needsInputTimer = setTimeout(() => {
          const nextStatus: AgentStatus = lastType === 'tool_use' ? 'needs_input' : 'done'
          process.stdout.write(`[proxy] ${sessionId} → status=${nextStatus}\n`)
          store.setStatus(sessionId, nextStatus)
          activeSessions.delete(sessionId)
        }, NEEDS_INPUT_TIMEOUT_MS)
        proxySession.needsInputTimer.unref()
      }

      serverRes.end()
    }

    if (decompress) {
      decompress.on('data', (chunk: Buffer) => {
        onText(chunk.toString('utf8'))
        serverRes.write(chunk)
      })
      decompress.on('end', onEnd)
      decompress.on('error', onEnd)
      pipeline(proxyRes, decompress, () => { /* errors handled above */ })
    } else {
      proxyRes.on('data', (chunk: Buffer) => {
        onText(chunk.toString('utf8'))
        serverRes.write(chunk)
      })
      proxyRes.on('end', onEnd)
    }
  })

  const activeSessions = new Map<string, ProxySession>()

  // remotePort → pid (invalidated on socket close)
  const portToPid = new Map<number, number>()
  // pid → { sessionId, lastSeenAt } (invalidated by TTL)
  const pidToSession = new Map<number, PidSessionEntry>()

  async function resolveSessionIdForRequest(req: IncomingMessage): Promise<string> {
    // Priority 1: explicit header
    const header = req.headers['x-watchtower-session']
    if (typeof header === 'string' && header.trim()) return header.trim()

    const remotePort = req.socket.remotePort
    if (!remotePort) return `unknown-${Date.now()}`

    // Evict stale port entry on socket close (one-time listener)
    if (!portToPid.has(remotePort)) {
      const socket = req.socket as Socket
      socket.once('close', () => portToPid.delete(remotePort))
    }

    // Priority 2: cached port → pid
    let pid = portToPid.get(remotePort) ?? null

    // Priority 3: lsof lookup
    if (pid === null) {
      pid = await lookupPid(remotePort)
      if (pid !== null) portToPid.set(remotePort, pid)
    }

    if (pid === null) {
      // Fallback: user-agent + port (same as before, last resort)
      return `${req.headers['user-agent'] ?? 'unknown'}-${remotePort}`
    }

    // Check pid → session cache, evict if TTL expired
    const now = Date.now()
    const existing = pidToSession.get(pid)
    if (existing) {
      if (now - existing.lastSeenAt < PID_SESSION_TTL_MS) {
        existing.lastSeenAt = now
        return existing.sessionId
      }
      pidToSession.delete(pid)
    }

    // New session for this pid — evict any stale session for the same pid first
    const ua = (req.headers['user-agent'] ?? 'agent').toLowerCase()
    const agentPrefix = ua.includes('claude') ? 'claude' : ua.includes('codex') ? 'codex' : ua.includes('gemini') ? 'gemini' : 'agent'
    const sessionId = `${agentPrefix}-${pid}`

    // Remove stale duplicate sessions for this pid (e.g. "agent-<pid>" from an
    // earlier request before the user-agent was known)
    for (const entry of pidToSession.values()) {
      if (entry.sessionId !== sessionId && entry.sessionId.endsWith(`-${pid}`)) {
        store.remove(entry.sessionId)
      }
    }

    pidToSession.set(pid, { sessionId, lastSeenAt: now })
    return sessionId
  }

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // Resolve vendor from request headers — determines upstream target and wire format
    const vendor = resolveVendor(req, vendorRegistry)
    if (!vendor) {
      res.writeHead(421, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        error: 'unknown_vendor',
        message: 'Cannot determine upstream API from request headers. Set User-Agent to include a known agent identifier, or add X-Watchtower-Vendor header.',
        supported_vendors: vendorRegistry.map((v) => v.name),
      }))
      return
    }

    const sessionId = await resolveSessionIdForRequest(req)
    const now = Date.now()

    process.stdout.write(`[proxy] ${new Date().toISOString()} ${req.method} ${req.url} session=${sessionId} vendor=${vendor.name} ua=${req.headers['user-agent'] ?? 'none'}\n`)

    // Read and re-inject body so http-proxy can forward it
    const rawBody = await collectBody(req)
    const body = parseJsonSafe(rawBody.toString('utf8'))

    // Extract PID from session ID (format: "<agent>-<pid>")
    const pidMatch = sessionId.match(/-(\d+)$/)
    const pid = pidMatch ? parseInt(pidMatch[1], 10) : null

    // Ensure session exists in store
    if (!store.get(sessionId)) {
      store.upsert({
        id: sessionId,
        name: sessionId,
        pid,
        agent: vendor.agentType,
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

    // Extract and store latest user prompt using vendor-specific format
    const prompt = vendor.extractUserPrompt(body)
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

    // Attach session ID and vendor to request so the proxyRes handler can use them
    const augmented = req as IncomingMessage & { _watchtowerSessionId?: string; _watchtowerVendor?: VendorConfig }
    augmented._watchtowerSessionId = sessionId
    augmented._watchtowerVendor = vendor

    // Re-inject the pre-read body as a buffer stream so http-proxy can forward it
    const bodyStream = Readable.from(rawBody)
    proxy.web(req, res, { target: vendor.upstreamBase, buffer: bodyStream })
  })

  return server
}

export function startProxy(store: SessionStore, options?: ProxyServerOptions): http.Server {
  const server = createProxyServer(store, options)
  server.listen(PROXY_PORT)
  return server
}
