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
    latestPrompt: null,
    git: null,
    startedAt: now,
    statusChangedAt: now,
    lastRequestAt: now,
    lastResponseAt: now,
    ...overrides
  }
}

describe('SessionStore', () => {
  let store: SessionStore

  beforeEach(() => {
    store = new SessionStore()
  })

  afterEach(() => {
    store.removeAllListeners()
  })

  // --- upsert ---

  describe('upsert', () => {
    it('adds a new session', () => {
      const session = makeSession()
      store.upsert(session)
      expect(store.get('test-id')).toEqual(session)
    })

    it('overwrites an existing session with the same id', () => {
      store.upsert(makeSession({ name: 'old-name' }))
      store.upsert(makeSession({ name: 'new-name' }))
      expect(store.get('test-id')?.name).toBe('new-name')
    })

    it('emits an "update" event with the session after upsert', (done) => {
      const session = makeSession()
      store.on('update', (s: Session) => {
        expect(s).toEqual(session)
        done()
      })
      store.upsert(session)
    })
  })

  // --- patch ---

  describe('patch', () => {
    it('merges partial fields into an existing session', () => {
      store.upsert(makeSession({ status: 'working' }))
      store.patch('test-id', { status: 'done' })
      expect(store.get('test-id')?.status).toBe('done')
    })

    it('does not mutate unrelated fields', () => {
      store.upsert(makeSession({ name: 'my-session' }))
      store.patch('test-id', { status: 'done' })
      expect(store.get('test-id')?.name).toBe('my-session')
    })

    it('returns false and does not emit when session does not exist', () => {
      const listener = jest.fn()
      store.on('update', listener)
      const result = store.patch('nonexistent', { status: 'done' })
      expect(result).toBe(false)
      expect(listener).not.toHaveBeenCalled()
    })

    it('returns true when patch succeeds', () => {
      store.upsert(makeSession())
      const result = store.patch('test-id', { status: 'done' })
      expect(result).toBe(true)
    })

    it('emits "update" event after a successful patch', (done) => {
      store.upsert(makeSession({ status: 'working' }))
      store.on('update', (s: Session) => {
        expect(s.status).toBe('needs_input')
        done()
      })
      store.patch('test-id', { status: 'needs_input' })
    })
  })

  // --- remove ---

  describe('remove', () => {
    it('deletes a session by id', () => {
      store.upsert(makeSession())
      store.remove('test-id')
      expect(store.get('test-id')).toBeUndefined()
    })

    it('returns true when session existed', () => {
      store.upsert(makeSession())
      expect(store.remove('test-id')).toBe(true)
    })

    it('returns false when session does not exist', () => {
      expect(store.remove('nonexistent')).toBe(false)
    })

    it('emits "remove" event with session id', (done) => {
      store.upsert(makeSession())
      store.on('remove', (id: string) => {
        expect(id).toBe('test-id')
        done()
      })
      store.remove('test-id')
    })
  })

  // --- get / getAll ---

  describe('get', () => {
    it('returns undefined for unknown id', () => {
      expect(store.get('missing')).toBeUndefined()
    })
  })

  describe('getAll', () => {
    it('returns empty array when no sessions', () => {
      expect(store.getAll()).toEqual([])
    })

    it('returns all sessions as an array', () => {
      store.upsert(makeSession({ id: 'a' }))
      store.upsert(makeSession({ id: 'b' }))
      expect(store.getAll()).toHaveLength(2)
    })

    it('returns a copy — mutations do not affect the store', () => {
      store.upsert(makeSession({ id: 'a' }))
      const all = store.getAll()
      all.push(makeSession({ id: 'z' }))
      expect(store.getAll()).toHaveLength(1)
    })
  })

  // --- setStatus convenience ---

  describe('setStatus', () => {
    it('updates status and statusChangedAt', () => {
      const before = Date.now()
      store.upsert(makeSession({ status: 'working', statusChangedAt: 0 }))
      store.setStatus('test-id', 'done')
      const session = store.get('test-id')!
      expect(session.status).toBe('done')
      expect(session.statusChangedAt).toBeGreaterThanOrEqual(before)
    })

    it('returns false for unknown session id', () => {
      expect(store.setStatus('missing', 'done')).toBe(false)
    })

    it('emits "update" after status change', (done) => {
      store.upsert(makeSession({ status: 'working' }))
      store.on('update', (s: Session) => {
        expect(s.status).toBe('error')
        done()
      })
      store.setStatus('test-id', 'error')
    })
  })

  // --- evictStale ---

  describe('evictStale', () => {
    it('removes done sessions older than ttl and emits remove', (done) => {
      store.upsert(makeSession({ id: 'old-done', status: 'done', statusChangedAt: Date.now() - 2000 }))
      store.on('remove', (id: string) => {
        expect(id).toBe('old-done')
        expect(store.get('old-done')).toBeUndefined()
        done()
      })
      store.evictStale(1000)
    })

    it('removes error sessions older than ttl', () => {
      store.upsert(makeSession({ id: 'old-error', status: 'error', statusChangedAt: Date.now() - 2000 }))
      store.evictStale(1000)
      expect(store.get('old-error')).toBeUndefined()
    })

    it('keeps sessions younger than ttl', () => {
      store.upsert(makeSession({ id: 'fresh', status: 'done', statusChangedAt: Date.now() }))
      store.evictStale(1000)
      expect(store.get('fresh')).toBeDefined()
    })

    it('keeps working and needs_input sessions regardless of age', () => {
      store.upsert(makeSession({ id: 'active', status: 'working', statusChangedAt: 0 }))
      store.evictStale(1000)
      expect(store.get('active')).toBeDefined()
    })
  })

  // --- event isolation ---

  describe('event isolation', () => {
    it('fires separate update events for separate sessions', () => {
      const updates: string[] = []
      store.on('update', (s: Session) => updates.push(s.id))
      store.upsert(makeSession({ id: 'a' }))
      store.upsert(makeSession({ id: 'b' }))
      expect(updates).toEqual(['a', 'b'])
    })
  })
})
