import { EventEmitter } from 'events'
import type { Session, AgentStatus } from './types'

export class SessionStore extends EventEmitter {
  private sessions: Map<string, Session> = new Map()

  upsert(session: Session): void {
    this.sessions.set(session.id, { ...session })
    this.emit('update', { ...session })
  }

  patch(id: string, fields: Partial<Session>): boolean {
    const existing = this.sessions.get(id)
    if (!existing) return false

    const updated = { ...existing, ...fields }
    this.sessions.set(id, updated)
    this.emit('update', { ...updated })
    return true
  }

  remove(id: string): boolean {
    if (!this.sessions.has(id)) return false
    this.sessions.delete(id)
    this.emit('remove', id)
    return true
  }

  get(id: string): Session | undefined {
    const session = this.sessions.get(id)
    return session ? { ...session } : undefined
  }

  getAll(): Session[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s }))
  }

  setStatus(id: string, status: AgentStatus): boolean {
    return this.patch(id, { status, statusChangedAt: Date.now() })
  }

  /** Remove sessions that have been in a terminal state longer than ttlMs. */
  evictStale(ttlMs: number): void {
    const cutoff = Date.now() - ttlMs
    for (const [id, session] of this.sessions) {
      if (
        (session.status === 'done' || session.status === 'error') &&
        session.statusChangedAt < cutoff
      ) {
        this.remove(id)
      }
    }
  }
}
