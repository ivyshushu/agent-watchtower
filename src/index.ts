import { SessionStore } from './store'
import { startProxy } from './proxy'
import { startServer } from './server'
import { GitPoller } from './git-poller'

const store = new SessionStore()
const poller = new GitPoller(store)

// Start git polling when a new session is created via the proxy
store.on('update', (session) => {
  if (!poller.isPolling(session.id) && session.status === 'working') {
    // Use process.cwd() as fallback — real CWD comes from lsof in a future phase
    poller.start(session.id, process.cwd())
  }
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
  poller.stopAll()
  proxyServer.close()
  appServer.close()
})

process.on('SIGINT', () => {
  poller.stopAll()
  proxyServer.close()
  appServer.close()
  process.exit(0)
})
