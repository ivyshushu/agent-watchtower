import { SessionStore } from './store'
import { startProxy } from './proxy'
import { startServer } from './server'
import { GitPoller, lookupCwd } from './git-poller'

const STALE_SESSION_TTL_MS = 60 * 60 * 1000 // 1 hour
const EVICTION_INTERVAL_MS = 5 * 60 * 1000  // check every 5 minutes

const store = new SessionStore()
const poller = new GitPoller(store)

// Check whether a PID is still alive without sending a real signal
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Periodically:
//   1. Evict sessions that have been in a terminal state for > 1 hour
//   2. Remove zombie sessions whose PID is no longer alive
//   3. Flag sessions whose PID is alive but working directory changed (stale)
const evictionTimer = setInterval(async () => {
  store.evictStale(STALE_SESSION_TTL_MS)

  for (const session of store.getAll()) {
    if (session.pid === null) continue

    // Zombie: process is dead — remove immediately regardless of status
    if (!isPidAlive(session.pid)) {
      process.stdout.write(`[evict] removing zombie session ${session.id} (pid ${session.pid} dead)\n`)
      store.remove(session.id)
      continue
    }

    // Stale: process alive but its CWD no longer matches the git root we recorded
    if (session.git?.repoRoot) {
      const cwd = await lookupCwd(session.pid)
      if (cwd !== null && !cwd.startsWith(session.git.repoRoot)) {
        if (!session.stale) {
          process.stdout.write(`[evict] flagging stale session ${session.id} (cwd=${cwd} != root=${session.git.repoRoot})\n`)
          store.patch(session.id, { stale: true })
        }
      } else if (session.stale) {
        // CWD is back in the expected root — clear the flag
        store.patch(session.id, { stale: false })
      }
    }
  }
}, EVICTION_INTERVAL_MS)
evictionTimer.unref()

// Start git polling when a new session is created via the proxy.
// Session IDs are formatted as "<agent>-<pid>" (e.g. "claude-12345").
// We extract the PID and use lsof to find that process's actual CWD.
store.on('update', (session) => {
  if (poller.isPolling(session.id) || session.status !== 'working') return

  const pidMatch = session.id.match(/-(\d+)$/)
  if (!pidMatch) {
    poller.start(session.id, process.cwd())
    return
  }

  const pid = parseInt(pidMatch[1], 10)
  lookupCwd(pid).then((cwd) => {
    poller.start(session.id, cwd ?? process.cwd())
  })
})

const proxyServer = startProxy(store)
const appServer = startServer(store)

proxyServer.on('listening', () => {
  const addr = proxyServer.address()
  const port = typeof addr === 'object' && addr ? addr.port : 7701
  process.stdout.write(`proxy listening on http://localhost:${port}\n`)
})

appServer.on('listening', () => {
  const addr = appServer.address()
  const port = typeof addr === 'object' && addr ? addr.port : 7700
  process.stdout.write(`dashboard at http://localhost:${port}\n`)
})

process.on('SIGTERM', () => {
  clearInterval(evictionTimer)
  poller.stopAll()
  proxyServer.close()
  appServer.close()
})

process.on('SIGINT', () => {
  clearInterval(evictionTimer)
  poller.stopAll()
  proxyServer.close()
  appServer.close()
  process.exit(0)
})
