import { execFile } from 'child_process'
import path from 'path'
import type { GitContext } from './types'
import type { SessionStore } from './store'

/** Look up the current working directory of a process by PID via lsof. */
export function lookupCwd(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'lsof',
      ['-a', '-d', 'cwd', '-p', String(pid), '-F', 'n'],
      { timeout: 2000 },
      (err, stdout) => {
        if (err || !stdout) { resolve(null); return }
        // Output: "p<pid>\nfcwd\nn<path>"
        const match = stdout.match(/^n(.+)$/m)
        resolve(match ? match[1].trim() : null)
      }
    )
  })
}

const POLL_INTERVAL_MS = 10_000

// ---------------------------------------------------------------------------
// Pure logic — exported for unit tests
// ---------------------------------------------------------------------------

export function parseRepoName(remoteUrl: string, repoRoot = ''): string {
  const trimmed = remoteUrl.trim()
  if (trimmed) {
    // Strip trailing .git, then take the last path segment
    const withoutGit = trimmed.replace(/\.git$/, '')
    const segment = withoutGit.split(/[/:]/).filter(Boolean).pop() ?? ''
    if (segment) return segment
  }
  return path.basename(repoRoot)
}

export interface WorktreeEntry {
  path: string
  shortName: string
  isMainTree: boolean
}

/**
 * Parses `git worktree list --porcelain` output and returns the worktree entry
 * matching `cwd`, or null if cwd is the main worktree or not found.
 */
export function parseWorktreeList(output: string, cwd: string): WorktreeEntry | null {
  if (!output.trim()) return null

  // Split into stanzas separated by blank lines
  const stanzas = output
    .split(/\n\n+/)
    .map((s) => s.trim())
    .filter(Boolean)

  if (stanzas.length === 0) return null

  // The first stanza is always the main worktree
  const mainPath = extractField(stanzas[0], 'worktree')

  // If cwd is the main tree, no worktree context
  if (cwd === mainPath) return null

  // Find the stanza whose worktree path matches cwd
  const matched = stanzas.slice(1).find((s) => extractField(s, 'worktree') === cwd)
  if (!matched) return null

  return {
    path: cwd,
    shortName: path.basename(cwd),
    isMainTree: false,
  }
}

function extractField(stanza: string, field: string): string {
  const line = stanza.split('\n').find((l) => l.startsWith(`${field} `))
  return line ? line.slice(field.length + 1).trim() : ''
}

export interface BuildGitContextInput {
  repoRoot: string
  branch: string
  remoteUrl: string
  worktreeListOutput: string
  cwd: string
}

export function buildGitContext(input: BuildGitContextInput): GitContext {
  const { repoRoot, branch, remoteUrl, worktreeListOutput, cwd } = input
  return {
    repoRoot,
    repoName: parseRepoName(remoteUrl, repoRoot),
    branch,
    worktree: parseWorktreeList(worktreeListOutput, cwd),
  }
}

// ---------------------------------------------------------------------------
// Git command runner
// ---------------------------------------------------------------------------

function run(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout: 5000 }, (err, stdout) => {
      // Resolve with empty string on error — git commands fail gracefully
      resolve(err ? '' : stdout.trim())
    })
  })
}

async function pollOnce(cwd: string): Promise<GitContext | null> {
  const [repoRoot, branch, remoteUrl, worktreeListOutput] = await Promise.all([
    run(['rev-parse', '--show-toplevel'], cwd),
    run(['branch', '--show-current'], cwd),
    run(['remote', 'get-url', 'origin'], cwd),
    run(['worktree', 'list', '--porcelain'], cwd),
  ])

  if (!repoRoot) return null

  return buildGitContext({ repoRoot, branch, remoteUrl, worktreeListOutput, cwd })
}

// ---------------------------------------------------------------------------
// Poller lifecycle
// ---------------------------------------------------------------------------

export class GitPoller {
  private timers: Map<string, ReturnType<typeof setInterval>> = new Map()

  constructor(private readonly store: SessionStore) {}

  isPolling(sessionId: string): boolean {
    return this.timers.has(sessionId)
  }

  start(sessionId: string, cwd: string): void {
    if (this.timers.has(sessionId)) return

    // Poll immediately, then on interval
    void this.poll(sessionId, cwd)
    const timer = setInterval(() => void this.poll(sessionId, cwd), POLL_INTERVAL_MS)
    timer.unref()
    this.timers.set(sessionId, timer)
  }

  stop(sessionId: string): void {
    const timer = this.timers.get(sessionId)
    if (timer) {
      clearInterval(timer)
      this.timers.delete(sessionId)
    }
  }

  stopAll(): void {
    for (const sessionId of this.timers.keys()) {
      this.stop(sessionId)
    }
  }

  private async poll(sessionId: string, cwd: string): Promise<void> {
    const ctx = await pollOnce(cwd)
    if (ctx) {
      this.store.patch(sessionId, { git: ctx })
    }
  }
}
