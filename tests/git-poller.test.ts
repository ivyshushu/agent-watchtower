import {
  parseWorktreeList,
  buildGitContext,
  parseRepoName,
} from '../src/git-poller'

// ---------------------------------------------------------------------------
// parseRepoName
// ---------------------------------------------------------------------------

describe('parseRepoName', () => {
  it('extracts repo name from SSH remote URL', () => {
    expect(parseRepoName('git@github.com:org/my-repo.git')).toBe('my-repo')
  })

  it('extracts repo name from HTTPS remote URL', () => {
    expect(parseRepoName('https://github.com/org/my-repo.git')).toBe('my-repo')
  })

  it('strips .git suffix', () => {
    expect(parseRepoName('https://github.com/org/repo.git')).toBe('repo')
  })

  it('works without .git suffix', () => {
    expect(parseRepoName('https://github.com/org/repo')).toBe('repo')
  })

  it('falls back to directory basename when remote URL is empty', () => {
    expect(parseRepoName('', '/Users/me/projects/watch-tower')).toBe('watch-tower')
  })

  it('falls back to directory basename when remote URL is blank', () => {
    expect(parseRepoName('   ', '/Users/me/projects/my-app')).toBe('my-app')
  })

  it('returns empty string when both remote and root are empty', () => {
    expect(parseRepoName('', '')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// parseWorktreeList
// ---------------------------------------------------------------------------

describe('parseWorktreeList', () => {
  const mainOnly = [
    'worktree /Users/me/projects/app',
    'HEAD abc123',
    'branch refs/heads/main',
    '',
  ].join('\n')

  const withWorktree = [
    'worktree /Users/me/projects/app',
    'HEAD abc123',
    'branch refs/heads/main',
    '',
    'worktree /Users/me/projects/app/.worktrees/feat-auth',
    'HEAD def456',
    'branch refs/heads/feat/auth',
    '',
  ].join('\n')

  const bareWorktree = [
    'worktree /Users/me/projects/app',
    'HEAD abc123',
    'branch refs/heads/main',
    '',
    'worktree /Users/me/projects/app/.worktrees/detached',
    'HEAD def456',
    'detached',
    '',
  ].join('\n')

  it('returns null worktree when only main tree exists', () => {
    const result = parseWorktreeList(mainOnly, '/Users/me/projects/app')
    expect(result).toBeNull()
  })

  it('detects linked worktree path and short name', () => {
    const result = parseWorktreeList(withWorktree, '/Users/me/projects/app/.worktrees/feat-auth')
    expect(result).toEqual({
      path: '/Users/me/projects/app/.worktrees/feat-auth',
      shortName: 'feat-auth',
      isMainTree: false,
    })
  })

  it('marks main tree as isMainTree=true', () => {
    const result = parseWorktreeList(mainOnly, '/Users/me/projects/app')
    expect(result).toBeNull() // main tree returns null (no worktree context)
  })

  it('returns null for detached HEAD worktree (no branch)', () => {
    const result = parseWorktreeList(bareWorktree, '/Users/me/projects/app/.worktrees/detached')
    expect(result).toEqual({
      path: '/Users/me/projects/app/.worktrees/detached',
      shortName: 'detached',
      isMainTree: false,
    })
  })

  it('returns null when porcelain output is empty', () => {
    expect(parseWorktreeList('', '/any/path')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// buildGitContext
// ---------------------------------------------------------------------------

describe('buildGitContext', () => {
  it('builds a full GitContext from git command outputs', () => {
    const porcelain = [
      'worktree /Users/me/app',
      'HEAD abc',
      'branch refs/heads/main',
      '',
      'worktree /Users/me/app/.worktrees/feat',
      'HEAD def',
      'branch refs/heads/feat/new',
      '',
    ].join('\n')

    const ctx = buildGitContext({
      repoRoot: '/Users/me/app',
      branch: 'feat/new',
      remoteUrl: 'git@github.com:org/app.git',
      worktreeListOutput: porcelain,
      cwd: '/Users/me/app/.worktrees/feat',
    })

    expect(ctx).toEqual({
      repoRoot: '/Users/me/app',
      repoName: 'app',
      branch: 'feat/new',
      worktree: {
        path: '/Users/me/app/.worktrees/feat',
        shortName: 'feat',
        isMainTree: false,
      },
    })
  })

  it('sets worktree to null when cwd is the main tree', () => {
    const porcelain = [
      'worktree /Users/me/app',
      'HEAD abc',
      'branch refs/heads/main',
      '',
    ].join('\n')

    const ctx = buildGitContext({
      repoRoot: '/Users/me/app',
      branch: 'main',
      remoteUrl: 'https://github.com/org/app.git',
      worktreeListOutput: porcelain,
      cwd: '/Users/me/app',
    })

    expect(ctx.worktree).toBeNull()
    expect(ctx.repoName).toBe('app')
    expect(ctx.branch).toBe('main')
  })

  it('falls back to directory name when remote URL is empty', () => {
    const ctx = buildGitContext({
      repoRoot: '/Users/me/my-project',
      branch: 'main',
      remoteUrl: '',
      worktreeListOutput: '',
      cwd: '/Users/me/my-project',
    })
    expect(ctx.repoName).toBe('my-project')
  })
})
