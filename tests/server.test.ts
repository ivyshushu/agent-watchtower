import http from 'http'
import request from 'supertest'
import { createServer } from '../src/server'
import { SessionStore } from '../src/store'
import type { Session } from '../src/types'

function makeSession(overrides: Partial<Session> = {}): Session {
  const now = Date.now()
  return {
    id: 'test-id',
    name: 'test-session',
    pid: null,
    agent: 'claude',
    status: 'working',
    latestPrompt: 'Fix the bug',
    git: null,
    startedAt: now,
    statusChangedAt: now,
    lastRequestAt: now,
    lastResponseAt: now,
    ...overrides,
  }
}

describe('GET /api/sessions', () => {
  it('returns empty array when no sessions', async () => {
    const store = new SessionStore()
    const app = createServer(store)
    const res = await request(app).get('/api/sessions')
    expect(res.status).toBe(200)
    expect(res.body).toEqual([])
  })

  it('returns all sessions', async () => {
    const store = new SessionStore()
    store.upsert(makeSession({ id: 'a', name: 'session-a' }))
    store.upsert(makeSession({ id: 'b', name: 'session-b' }))
    const app = createServer(store)
    const res = await request(app).get('/api/sessions')
    expect(res.status).toBe(200)
    expect(res.body).toHaveLength(2)
    expect(res.body.map((s: Session) => s.id).sort()).toEqual(['a', 'b'])
  })
})

describe('POST /api/status', () => {
  it('updates session status and returns 200', async () => {
    const store = new SessionStore()
    store.upsert(makeSession({ id: 'sess1', status: 'working' }))
    const app = createServer(store)

    const res = await request(app)
      .post('/api/status')
      .send({ session: 'sess1', status: 'done' })

    expect(res.status).toBe(200)
    expect(store.get('sess1')?.status).toBe('done')
  })

  it('returns 404 when session does not exist', async () => {
    const store = new SessionStore()
    const app = createServer(store)
    const res = await request(app)
      .post('/api/status')
      .send({ session: 'missing', status: 'done' })
    expect(res.status).toBe(404)
  })

  it('returns 400 when status is invalid', async () => {
    const store = new SessionStore()
    store.upsert(makeSession({ id: 's1' }))
    const app = createServer(store)
    const res = await request(app)
      .post('/api/status')
      .send({ session: 's1', status: 'flying' })
    expect(res.status).toBe(400)
  })

  it('returns 400 when body is missing required fields', async () => {
    const store = new SessionStore()
    const app = createServer(store)
    const res = await request(app).post('/api/status').send({})
    expect(res.status).toBe(400)
  })
})

describe('GET /api/events (SSE)', () => {
  it('responds with text/event-stream content type', (done) => {
    const store = new SessionStore()
    const app = createServer(store)
    const server = app.listen(0, () => {
      const addr = server.address() as { port: number }
      const req = http.get(
        `http://127.0.0.1:${addr.port}/api/events`,
        (res: http.IncomingMessage) => {
          expect(res.headers['content-type']).toContain('text/event-stream')
          req.destroy()
          server.close(done)
        }
      )
      req.on('error', () => server.close(done))
    })
  })

  it('sends a connected event on subscribe', (done) => {
    const store = new SessionStore()
    const app = createServer(store)
    const server = app.listen(0, () => {
      const addr = server.address() as { port: number }
      let data = ''
      const req = http.get(
        `http://127.0.0.1:${addr.port}/api/events`,
        (res: http.IncomingMessage) => {
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString()
            if (data.includes('connected')) {
              req.destroy()
              server.close(done)
            }
          })
        }
      )
      req.on('error', () => server.close(done))
    })
  })
})

// GET / serves dashboard.html — tested in e2e when the full server is running
