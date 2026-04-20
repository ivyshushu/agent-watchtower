import { GitPoller } from '../src/git-poller'
import { SessionStore } from '../src/store'
import type { Session } from '../src/types'

const REPO_CWD = process.cwd() // watch-tower repo itself — always a valid git dir

function makeSession(id: string): Session {
  const now = Date.now()
  return {
    id,
    name: id,
    pid: null,
    agent: 'claude',
    status: 'working',
    latestPrompt: null,
    git: null,
    startedAt: now,
    statusChangedAt: now,
    lastRequestAt: now,
    lastResponseAt: now,
  }
}

describe('GitPoller', () => {
  let store: SessionStore
  let poller: GitPoller

  beforeEach(() => {
    store = new SessionStore()
    poller = new GitPoller(store)
  })

  afterEach(() => {
    poller.stopAll()
    store.removeAllListeners()
  })

  /** Wait until a store update arrives with a non-null git field for sessionId */
  function waitForGit(sessionId: string, timeoutMs = 5000): Promise<Session> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for git on ${sessionId}`)), timeoutMs)
      store.on('update', function handler(s: Session) {
        if (s.id === sessionId && s.git) {
          clearTimeout(timer)
          store.off('update', handler)
          resolve(s)
        }
      })
    })
  }

  it('populates git context in store after first poll', async () => {
    store.upsert(makeSession('s1'))
    poller.start('s1', REPO_CWD)

    const session = await waitForGit('s1')
    expect(session.git).not.toBeNull()
    expect(session.git?.repoName).toBe('agent-watchtower')
    expect(typeof session.git?.branch).toBe('string')
  })

  it('does not start a second timer for the same session', async () => {
    store.upsert(makeSession('s2'))

    let updateCount = 0
    store.on('update', (s: Session) => {
      if (s.id === 's2' && s.git) updateCount++
    })

    poller.start('s2', REPO_CWD)
    poller.start('s2', REPO_CWD) // second call should be ignored

    await waitForGit('s2')

    // Only one immediate poll should have fired
    expect(updateCount).toBe(1)
  })

  it('stop cancels polling for a session', async () => {
    store.upsert(makeSession('s3'))
    poller.start('s3', REPO_CWD)
    await waitForGit('s3')

    poller.stop('s3')

    let updateAfterStop = 0
    store.on('update', (s: Session) => {
      if (s.id === 's3') updateAfterStop++
    })

    // Wait a short time — no new updates should arrive after stop
    await new Promise((r) => setTimeout(r, 200))
    expect(updateAfterStop).toBe(0)
  })

  it('stopAll cancels all active pollers', async () => {
    store.upsert(makeSession('sA'))
    store.upsert(makeSession('sB'))
    poller.start('sA', REPO_CWD)
    poller.start('sB', REPO_CWD)

    await Promise.all([waitForGit('sA'), waitForGit('sB')])

    poller.stopAll()

    let updatesAfterStop = 0
    store.on('update', () => updatesAfterStop++)

    await new Promise((r) => setTimeout(r, 200))
    expect(updatesAfterStop).toBe(0)
  })

  it('does not update git when cwd is not a git repository', async () => {
    store.upsert(makeSession('s4'))
    poller.start('s4', '/tmp') // not a git repo

    // Give it time to attempt and fail the poll
    await new Promise((r) => setTimeout(r, 500))

    // git context should remain null — pollOnce returns null for non-git dirs
    expect(store.get('s4')?.git).toBeNull()
  })
})
