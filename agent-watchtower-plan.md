# Agent Watchtower — Browser Dashboard for AI Agent Sessions

## Overview

**Agent Watchtower** is a local HTTP proxy + Express server + Chrome dashboard that monitors your AI coding agent sessions (Claude Code, Codex, Gemini CLI, etc.) and shows their live status, latest user prompt, and git context in a browser tab at `localhost:7700`.

Designed for macOS developers running multiple coding agents in parallel, often across git worktrees in the same repo.

---

## Existing Landscape

There are several tools in this space as of early 2026, all TUI-based:

| Tool               | Approach                           | Gap                                       |
|--------------------|------------------------------------|--------------------------------------------|
| **agtx**           | Kanban + tmux + orchestrator agent | No browser UI, coding-agent-only           |
| **Chloe**          | Rust TUI, kanban, vim nav          | No browser UI, no progress API             |
| **Agent of Empires**| TUI + Docker sandboxing           | No browser UI, no prompt capture           |
| **OpenSessions**   | tmux sidebar + HTTP status API     | TUI-only, no worktree awareness            |
| **h2**             | Agent runner + Telegram notify     | No dashboard, no visual overview           |
| **Termdock**       | GUI with drag-resize panes         | macOS only GUI, not browser-based          |
| **tamux**          | Full multiplexer + agent DAG       | Heavy, replaces your terminal entirely     |
| **wmux**           | Windows multi-agent mux            | Windows-only                               |

**Agent Watchtower's differentiators:**

1. **Browser-based** — Chrome tab on a second monitor, or any device on your LAN. No keybinding conflicts.
2. **Proxy-first architecture** — intercepts agent↔API traffic instead of screen-scraping terminals. Accurate status and prompt capture with no regex.
3. **Terminal-agnostic** — works in iTerm2, Terminal.app, VS Code, tmux, anything. No multiplexer lock-in.
4. **Git worktree awareness** — color-coded worktree tags, grouped by repo.
5. **Minimal state model** — four states: working, needs_input, error, done. Focused on the one thing that matters: knowing when an agent needs you.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│  Chrome Tab — localhost:7700                                  │
│  ┌────────────────────────────────────────────────────────┐  │
│  │  React Dashboard (SSE live updates)                    │  │
│  │  • Session cards: status, prompt, git context          │  │
│  │  • Attention priority (needs_input floats to top)      │  │
│  │  • Desktop notifications when agent needs input        │  │
│  └────────────────────────────────────────────────────────┘  │
└───────────────────────┬──────────────────────────────────────┘
                        │ SSE (Server-Sent Events)
                        │ + REST API
┌───────────────────────▼──────────────────────────────────────┐
│  Watchtower Server (Express) — Port 7700                           │
│                                                               │
│  ┌──────────────┐  ┌──────────────┐  ┌────────────────────┐  │
│  │ Session Store │  │ SSE Broadcast│  │ Git Poller         │  │
│  │ (in-memory)  │  │ (to browser) │  │ (every 10s/session)│  │
│  └──────────────┘  └──────────────┘  └────────────────────┘  │
└───────────────────────▲──────────────────────────────────────┘
                        │ events from proxy
┌───────────────────────┴──────────────────────────────────────┐
│  Watchtower Proxy — Port 7701                                      │
│                                                               │
│  Intercepts all agent ↔ API traffic:                          │
│  • User prompts    (from request body)                        │
│  • Agent status    (streaming = working, done = idle)         │
│  • Error responses (4xx/5xx = error state)                    │
│  • Token usage     (from response headers/body)               │
│  • CWD / repo      (from system prompt content + process PID) │
│                                                               │
│  Forwards everything transparently — agents don't notice.     │
└───────────────────────▲──────────────────────────────────────┘
                        │ HTTPS (forwarded)
        ┌───────────────┴──────────────────┐
        │                                  │
   Agent sessions                     Upstream APIs
   (any terminal)                     api.anthropic.com
                                      api.openai.com
   ┌──────────┐ ┌──────────┐         etc.
   │ Claude   │ │ Codex    │
   │ Code     │ │          │
   │ (iTerm2) │ │ (VS Code)│
   └──────────┘ └──────────┘
   
   Configured via env var:
   ANTHROPIC_BASE_URL=http://localhost:7701/v1
   OPENAI_BASE_URL=http://localhost:7701/v1
```

---

## Core Components

### 1. API Proxy (`proxy.ts`)

The heart of Agent Watchtower. A transparent HTTP proxy that sits between agents and their upstream APIs. Agents connect to it via standard env vars that all major agents support.

**What it captures from each request/response:**

```
REQUEST (agent → API):
├── User prompt        → message with role:"user" in the messages array
├── Session identity   → derived from connection (port/PID) or X-Session header
└── System prompt      → often contains CWD, project context, CLAUDE.md

RESPONSE (API → agent):
├── Streaming status   → chunks arriving = "working", stream ends = "done"
├── Error status       → HTTP 4xx/5xx or error in response body = "error"
├── Needs input        → tool_use requiring confirmation (agent-specific)
└── Token usage        → from usage object in response
```

**How agents connect:**

```bash
# Claude Code — supports ANTHROPIC_BASE_URL natively
export ANTHROPIC_BASE_URL=http://localhost:7701

# Codex — supports OPENAI_BASE_URL
export OPENAI_BASE_URL=http://localhost:7701

# Or launch via wrapper that sets env vars automatically:
watchtower run claude
watchtower run codex
```

**Session identity:**

Each agent process opens a persistent connection or a sequence of connections from the same source port. The proxy tracks sessions by:
1. Explicit `X-Watchtower-Session` header (if using `watchtower run`)
2. Source PID (via `lsof` on the connection's source port)
3. Distinct `system` prompt fingerprint (different agents send different system prompts)

### 2. Needs-Input Detection

This is the most critical feature. How the proxy knows an agent is waiting for user input:

**Claude Code:** When Claude Code wants user confirmation (e.g., for running a bash command or writing a file), the API response contains a `tool_use` block. Claude Code then pauses and prompts the user locally before sending the next request. The proxy detects this as: *"response stream ended with tool_use, and no follow-up request has arrived within N seconds"* → `needs_input`.

**Codex:** Similar pattern — tool calls that require approval show up in the response, and the next request is delayed until the user confirms.

**General heuristic:** If the proxy sees a completed response and no new request arrives within a configurable timeout (default: 10s), the session transitions to `needs_input` or `done`. The distinction: if the last response was a tool_use, it's `needs_input`. If it was a final assistant message, it's `done`.

```
Response stream ends
       │
       ├── Last content = tool_use → wait 10s → no new request → NEEDS_INPUT
       ├── Last content = text (final) → wait 10s → no new request → DONE
       └── HTTP error / error in body → ERROR
       
New request arrives → WORKING (regardless of previous state)
```

### 3. Git Metadata Poller (`git-poller.ts`)

Captures repo name, branch, and worktree info independently of the terminal.

**Data sources (in priority order):**

```
1. Process CWD (always available)
   │  From the agent's PID (discovered via proxy connection):
   │  lsof -d cwd -p <pid>  →  /Users/me/projects/myapp/.worktrees/oauth2
   │
2. System prompt content (bonus, passive)
   │  Claude Code's first request often includes file paths and project root
   │  in the system prompt. Parse once per session.
   │
3. Tool call file paths (bonus, passive)
   │  write_file("/Users/me/projects/myapp/src/auth.ts")
   │  → extract repo root from first absolute path seen

From CWD, run git commands (every 10s per session):

   git -C <cwd> rev-parse --show-toplevel     → repo root
   git -C <cwd> branch --show-current         → current branch
   git -C <cwd> worktree list --porcelain     → worktree info
   git -C <cwd> remote get-url origin         → repo name
```

Produces:

```typescript
interface GitContext {
  repoRoot: string;          // "/Users/me/projects/myapp"
  repoName: string;          // "myapp" (from remote or directory name)
  branch: string;            // "feat/oauth2-migration"
  worktree: {
    path: string;            // ".worktrees/oauth2-migration"
    shortName: string;       // "oauth2-migration"
    isMainTree: boolean;
  } | null;
}
```

Branch is polled every 10s because agents can switch branches mid-session. Git commands are fast (~2ms each), so even 10 sessions × 3 commands × every 10s is negligible.

### 4. Express Server (`server.ts`)

Minimal Express app:

```
GET  /                    → Serve dashboard (single HTML file)
GET  /api/sessions        → Current state of all sessions (JSON)
GET  /api/events          → SSE stream (text/event-stream)
POST /api/status          → External status push (for scripts)
POST /api/focus/:session  → Focus terminal (if tmux is available)
```

**SSE implementation** (Express supports this natively):

```typescript
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  
  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  
  store.on('update', send);
  req.on('close', () => store.off('update', send));
});
```

### 5. Chrome Dashboard (`dashboard.html`)

Single self-contained HTML file with inline React + Tailwind (from CDN). No build step.

**Session card shows:**
- Session name + agent type icon
- **Status badge** — one of four states, color-coded
- **Latest user prompt** — extracted from proxy request body
- **Git context** — branch, repo name, worktree tag (color-coded)
- Terminal-style preview of last activity (optional)
- Time in current state

**Attention model:**
- `needs_input` and `error` cards float to the top
- Pulsing indicator + browser desktop notification
- Optional audio chime

---

## Status Model

Four states. That's it.

```
┌─────────────────────────────────────────────────────┐
│                                                     │
│   WORKING ──────→ NEEDS_INPUT                       │
│     │                 │                             │
│     │                 │ (user responds,             │
│     │                 │  new request arrives)       │
│     │                 │                             │
│     ▼                 ▼                             │
│   DONE ◄────── WORKING (again)                      │
│                                                     │
│   ERROR can occur from any state                    │
│   (HTTP error, timeout, crash)                      │
│                                                     │
└─────────────────────────────────────────────────────┘

WORKING      Agent is sending/receiving from the API.
             Streaming response in progress, or request just sent.
             Color: blue

NEEDS_INPUT  Agent finished a response that requires user action.
             Tool use awaiting confirmation, or agent asked a question.
             No new request has arrived within timeout.
             Color: red (pulsing). Triggers notification.

ERROR        API returned an error, or agent process crashed.
             Color: red (solid).

DONE         Agent completed its task. Final assistant message sent,
             no pending tool use, no new request.
             Color: green
```

### Why only four states

- `thinking` and `tool_use` and `generating` and `compacting` are all **working** from the user's perspective. You don't need to do anything.
- `idle` is ambiguous (could be done or waiting) — the proxy resolves this by checking what the last response contained.
- The only state that demands action is `needs_input`. Everything else is informational.

Granular sub-states (thinking, tool_use, compacting) can be added later as optional detail within the "working" state if there's demand.

---

## Session Data Model

```typescript
interface Session {
  id: string;                    // unique session identifier
  name: string;                  // display name (from session header or agent type + index)
  agent: "claude" | "codex" | "gemini" | "unknown";
  status: "working" | "needs_input" | "error" | "done";

  // Prompt (from proxy request body)
  latestPrompt: string | null;

  // Git context (from process CWD + git commands)
  git: GitContext | null;

  // Timing
  startedAt: number;             // session first seen
  statusChangedAt: number;       // last state transition
  lastRequestAt: number;         // last API request timestamp
  lastResponseAt: number;        // last API response completion

  // Optional (from push API or proxy)
  tokenUsage?: { input: number; output: number };
  errorMessage?: string;
}
```

---

## File Structure

```
agent-watchtower/
├── package.json
├── tsconfig.json
├── src/
│   ├── server.ts            # Express HTTP + SSE server (port 7700)
│   ├── proxy.ts             # Transparent API proxy (port 7701)
│   ├── store.ts             # In-memory session state + event emitter
│   ├── git-poller.ts        # Periodic git metadata collection
│   ├── dashboard.html       # Self-contained React SPA
│   └── types.ts             # Shared TypeScript interfaces
└── bin/
    └── watchtower                # CLI entry point
```

Six source files. No config directory, no YAML, no patterns to maintain.

---

## Installation & Usage

```bash
# Install
npm install -g agent-watchtower

# Start server + proxy
watchtower start

# Opens localhost:7700 in your default browser
watchtower open
```

### Connect your agents

Set env vars to route agent traffic through the Watchtower proxy:

```bash
# In your shell profile (~/.zshrc) or per-session:
export ANTHROPIC_BASE_URL=http://localhost:7701
export OPENAI_BASE_URL=http://localhost:7701

# Then just use your agents normally, in any terminal:
claude                          # iTerm2 tab
codex                           # VS Code terminal
```

Or use the wrapper for automatic env setup + naming:

```bash
watchtower run claude --name auth-refactor
watchtower run codex --name test-coverage
```

### Git worktree workflow

```bash
# Set up worktrees as usual
git worktree add .worktrees/oauth2-migration feat/oauth2-migration
git worktree add .worktrees/rest-api-v2 feat/rest-api-v2

# Launch agents in worktree directories
cd .worktrees/oauth2-migration && watchtower run claude --name auth
cd .worktrees/rest-api-v2 && watchtower run claude --name api

# Watchtower auto-detects worktrees from CWD and shows
# color-coded tags on the dashboard
```

### Push status from external scripts

```bash
curl -X POST http://localhost:7700/api/status \
  -H 'Content-Type: application/json' \
  -d '{"session":"deploy","status":"working"}'
```

---

## Build Plan

### Phase 1 — Core MVP (Week 1-2)
- [x] ~~Express server with SSE endpoint~~
- [x] ~~API proxy: transparent forwarding, request/response interception~~
- [x] ~~Session tracking by connection identity~~
- [x] ~~User prompt extraction from request body~~
- [x] ~~Status detection: working / needs_input / error / done~~
- [x] ~~Git metadata from process CWD (repo, branch, worktree)~~
- [x] ~~React dashboard: session cards, status badges, prompt display~~
- [x] ~~Worktree tags (color-coded) on cards~~
- [x] ~~Attention priority sorting (needs_input to top)~~
- [x] ~~Browser desktop notifications for needs_input~~

### Phase 1.5 — Vendor-Agnostic Proxy (Runtime Routing)
- [ ] `VendorConfig` interface in `types.ts` (name, agentType, upstreamBase, wire-format adapters)
- [ ] Vendor config registry in `src/vendors.ts` with `resolveVendor()` function
- [ ] Anthropic adapter: wrap existing `extractUserPrompt`, `extractTokenUsage`, `classifyLastContent`
- [ ] Per-request upstream routing in proxy (replace startup-time `upstreamBase`)
- [ ] 421 error response for unrecognised vendors
- [ ] Unit tests for vendor config and `resolveVendor` (`tests/vendors.test.ts`)
- [ ] Integration test updates for new `createProxyServer` signature

### Phase 2 — Polish (Week 3)
- [x] ~~`watchtower run <agent>` wrapper with auto env setup + session naming~~
- [ ] Expandable cards with full prompt text
- [ ] Filter tabs: All / Needs Attention / by agent type
- [ ] Stats bar: sessions, active, worktrees, repos
- [ ] Audio chime option
- [x] ~~Token usage display (from API response)~~
- [ ] Session duration timers

### Phase 3 — History & Persistence (Week 4)
- [ ] State transition logging to SQLite
- [ ] Prompt history per session
- [ ] Timeline visualization
- [ ] Session summary stats

### Phase 4 — Extensibility (Week 5+)
- [x] ~~POST /api/status for external integrations~~
- [ ] OpenAI vendor adapter (Chat Completions format)
- [ ] Google/Gemini vendor adapter
- [ ] Multi-repo grouping with visual headers
- [ ] LAN-accessible dashboard
- [ ] Optional tmux integration (focus-to-session)
- [ ] Worktree map visualization

---

## Tech Stack

| Layer     | Choice     | Why                                           |
|-----------|------------|-----------------------------------------------|
| Runtime   | Node.js    | Universal, stable, everyone has it             |
| Server    | Express    | Battle-tested, native SSE support, minimal     |
| Proxy     | http-proxy | Proven Node.js HTTP proxy, handles streaming   |
| Dashboard | React (CDN)| Single HTML file, no build step                |
| Styling   | Tailwind (CDN)| Rapid UI iteration                          |
| State     | In-memory  | Simple, no DB for MVP                          |
| History   | SQLite     | Phase 3, lightweight                           |
| Git       | git CLI    | Worktree list, branch detection, ~2ms/call     |

---

## Key Design Decisions

1. **Proxy-first, not screen-scraping** — intercepting agent↔API traffic gives us accurate status, exact user prompts, and token usage — no regex patterns to maintain, no terminal output to parse. Falls back gracefully: if an agent doesn't route through the proxy, it simply doesn't appear on the dashboard.

2. **Terminal-agnostic** — because the proxy captures data at the HTTP layer, agents can run in any terminal (iTerm2, VS Code, Terminal.app, tmux, Zellij). No multiplexer lock-in.

3. **Four states, not eight** — working / needs_input / error / done. The user only needs to act on `needs_input`. Everything else is informational. Sub-states can be added later as progressive detail.

4. **Express over Bun** — Express is battle-tested, universally known, and SSE is trivial to implement with `res.write()`. The server workload is light enough that runtime performance is irrelevant.

5. **Git metadata from process CWD** — using `lsof` to find the agent's working directory, then running git commands against it. Works regardless of terminal. Polled every 10s, costs ~6ms per session.

6. **Worktree-first UI** — multiple agents on the same repo is the primary use case. Worktree tags are a first-class UI element with consistent color hashing.

7. **Single HTML dashboard** — no build step, no bundler. One file with inline React + Tailwind from CDN. Ship it, customize it, done.

---

## Open Questions

- **Gemini CLI routing** — does Gemini CLI support a base URL override? If not, it won't work with the proxy and would need a fallback (structured output capture or tmux scraping).
- **Multiple users** — if the dashboard is LAN-accessible, should sessions be scoped per user or global?
- **Agent crash detection** — if an agent process dies, the proxy won't see a clean "done". We need a heartbeat or process-alive check to detect crashes and show error state.
