import express from 'express'
import path from 'path'
import type { Request, Response } from 'express'
import type { SessionStore } from './store'
import type { AgentStatus, Session } from './types'

const VALID_STATUSES = new Set<AgentStatus>(['working', 'needs_input', 'error', 'done'])
const SERVER_PORT = 7700

// ---------------------------------------------------------------------------
// Factory — creates the Express app bound to a store (testable without listen)
// ---------------------------------------------------------------------------

export function createServer(store: SessionStore): express.Application {
  const app = express()
  app.use(express.json())

  // --- Dashboard ---
  // dashboard.html lives at the project root (not compiled into dist/)
  app.get('/', (_req: Request, res: Response) => {
    res.sendFile(path.resolve(__dirname, '..', 'dashboard.html'))
  })

  // --- REST: list sessions ---
  app.get('/api/sessions', (_req: Request, res: Response) => {
    res.json(store.getAll())
  })

  // --- SSE: live updates ---
  app.get('/api/events', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.flushHeaders()

    // Send initial connected event
    res.write('event: connected\ndata: {}\n\n')

    const onUpdate = (session: Session) => {
      res.write(`event: update\ndata: ${JSON.stringify(session)}\n\n`)
    }

    const onRemove = (id: string) => {
      res.write(`event: remove\ndata: ${JSON.stringify({ id })}\n\n`)
    }

    store.on('update', onUpdate)
    store.on('remove', onRemove)

    req.on('close', () => {
      store.off('update', onUpdate)
      store.off('remove', onRemove)
    })
  })

  // --- REST: delete a session ---
  app.delete('/api/sessions/:id', (req: Request, res: Response) => {
    const removed = store.remove(req.params.id)
    if (!removed) {
      res.status(404).json({ error: `session not found: ${req.params.id}` })
      return
    }
    res.json({ ok: true })
  })

  // --- REST: external status push ---
  app.post('/api/status', (req: Request, res: Response) => {
    const { session, status } = req.body as { session?: string; status?: string }

    if (!session || !status) {
      res.status(400).json({ error: 'session and status are required' })
      return
    }

    if (!VALID_STATUSES.has(status as AgentStatus)) {
      res.status(400).json({ error: `invalid status: ${status}` })
      return
    }

    const updated = store.setStatus(session, status as AgentStatus)
    if (!updated) {
      res.status(404).json({ error: `session not found: ${session}` })
      return
    }

    res.json({ ok: true })
  })

  return app
}

// ---------------------------------------------------------------------------
// Start — called by the CLI entry point
// ---------------------------------------------------------------------------

export function startServer(store: SessionStore): ReturnType<express.Application['listen']> {
  const app = createServer(store)
  return app.listen(SERVER_PORT)
}
