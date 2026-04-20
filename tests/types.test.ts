import type { Session, GitContext, AgentStatus, AgentType, StatusPushPayload } from '../src/types'

describe('types', () => {
  it('Session shape is structurally correct', () => {
    const session: Session = {
      id: 'abc123',
      name: 'test-session',
      pid: 12345,
      agent: 'claude',
      status: 'working',
      latestPrompt: 'Fix the bug',
      git: null,
      startedAt: Date.now(),
      statusChangedAt: Date.now(),
      lastRequestAt: Date.now(),
      lastResponseAt: Date.now()
    }
    expect(session.id).toBe('abc123')
    expect(session.status).toBe('working')
  })

  it('GitContext shape is structurally correct', () => {
    const git: GitContext = {
      repoRoot: '/Users/me/projects/app',
      repoName: 'app',
      branch: 'main',
      worktree: {
        path: '.worktrees/feat',
        shortName: 'feat',
        isMainTree: false
      }
    }
    expect(git.branch).toBe('main')
    expect(git.worktree?.isMainTree).toBe(false)
  })

  it('AgentStatus union covers all four states', () => {
    const states: AgentStatus[] = ['working', 'needs_input', 'error', 'done']
    expect(states).toHaveLength(4)
  })

  it('AgentType union covers all four agents', () => {
    const agents: AgentType[] = ['claude', 'codex', 'gemini', 'unknown']
    expect(agents).toHaveLength(4)
  })

  it('StatusPushPayload is structurally correct', () => {
    const payload: StatusPushPayload = {
      session: 'my-session',
      status: 'done'
    }
    expect(payload.session).toBe('my-session')
    expect(payload.message).toBeUndefined()
  })
})
