# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Agent Watchtower** is a local HTTP proxy + Express server + browser dashboard that monitors AI coding agent sessions (Claude Code, Codex, Gemini CLI, etc.) and shows their live status, latest prompt, and git context at `localhost:7700`.

Primary use case: macOS developers running multiple AI agents in parallel, often across git worktrees in the same repo.

## Commands

```bash
# Install dependencies
npm install

# Development (watch mode)
npm run dev

# Build TypeScript
npm run build

# Run all tests
npm test

# Run a single test file
npm test -- --testPathPattern=proxy.test.ts

# Run tests with coverage
npm run test:coverage

# Lint
npm run lint

# Start the server (after build)
npm start

# Start in dev mode (ts-node)
npm run dev
```

## Architecture

Two ports, one process:

- **Port 7700** — Express HTTP server serving the dashboard and REST/SSE API
- **Port 7701** — Transparent HTTP proxy intercepting agent ↔ upstream API traffic

```
Agent (any terminal)
  → proxy:7701 (intercept + forward)
    → upstream API (api.anthropic.com, api.openai.com)
  → events pushed to server:7700
    → SSE stream to browser dashboard
```

### Source Files (`src/`)

| File | Responsibility |
|------|---------------|
| `proxy.ts` | Transparent HTTP proxy; per-request vendor routing, captures prompts/status/tokens |
| `vendors.ts` | Vendor config registry; `resolveVendor()` maps User-Agent to upstream + wire-format adapters |
| `server.ts` | Express app: serves dashboard, REST endpoints, SSE stream |
| `store.ts` | In-memory session state; EventEmitter for SSE broadcast |
| `git-poller.ts` | Periodic `git` CLI calls against agent CWD to capture repo/branch/worktree |
| `types.ts` | Shared TypeScript interfaces (`Session`, `GitContext`, `VendorConfig`, etc.) |
| `dashboard.html` | Self-contained React SPA (inline React + Tailwind from CDN, no build step) |

### Key Types (`src/types.ts`)

```typescript
type AgentType = "claude" | "codex" | "gemini" | "unknown";
type AgentStatus = "working" | "needs_input" | "error" | "done";
type LastContentType = "text" | "tool_use";

interface VendorConfig {
  readonly name: string;            // e.g. 'anthropic'
  readonly agentType: AgentType;
  readonly upstreamBase: string;    // e.g. 'https://api.anthropic.com'
  readonly isCompletionRequest: (url: string) => boolean;
  readonly extractUserPrompt: (body: Record<string, unknown>) => string | null;
  readonly extractTokenUsage: (body: Record<string, unknown>) => { input: number; output: number } | null;
  readonly classifyLastContent: (chunks: Record<string, unknown>[]) => LastContentType;
}

interface Session {
  id: string;
  name: string;
  pid: number | null;
  agent: AgentType;
  status: AgentStatus;
  latestPrompt: string | null;
  git: GitContext | null;
  startedAt: number;
  statusChangedAt: number;
  lastRequestAt: number;
  lastResponseAt: number;
  tokenUsage?: { input: number; output: number };
  errorMessage?: string;
  errorCode?: number;
  stale?: boolean;
}

interface GitContext {
  repoRoot: string;
  repoName: string;
  branch: string;
  worktree: { path: string; shortName: string; isMainTree: boolean } | null;
}
```

### Vendor Routing (`src/vendors.ts`)

The proxy resolves the upstream API target at request time (not at startup). Each vendor config bundles the upstream URL with wire-format adapters for prompt extraction, token usage, and content classification.

Vendor is resolved per-request by (in priority order):
1. `X-Watchtower-Vendor` header (explicit override)
2. User-Agent substring matching (e.g. "claude" -> Anthropic)
3. Unknown -> 421 error

Currently only the Anthropic adapter is implemented. OpenAI and Gemini adapters are planned for Phase 4.

## Status State Machine

```
WORKING → (stream ends, last=tool_use, no new req in 10s) → NEEDS_INPUT
WORKING → (stream ends, last=text, no new req in 10s)     → DONE
WORKING → (HTTP 4xx/5xx or error body)                    → ERROR
NEEDS_INPUT → (new request arrives)                        → WORKING
any → (new request arrives)                               → WORKING
```

## Session Identity

The proxy identifies agent sessions by (in priority order):
1. `X-Watchtower-Session` request header (set by `watchtower run` wrapper)
2. Source PID discovered via `lsof` on the connection's source port
3. System prompt fingerprint (agents send distinct system prompts)

## Git Polling

`git-poller.ts` runs every 10s per session using the agent's process CWD:
```bash
lsof -d cwd -p <pid>                    # get agent's working directory
git -C <cwd> rev-parse --show-toplevel  # repo root
git -C <cwd> branch --show-current     # current branch
git -C <cwd> worktree list --porcelain  # worktree info
git -C <cwd> remote get-url origin      # repo name
```

## REST API

```
GET  /                    → dashboard.html
GET  /api/sessions        → all sessions (JSON)
GET  /api/events          → SSE stream
POST /api/status          → external status push { session, status }
POST /api/focus/:session  → focus tmux pane (if tmux available)
```

## Agent Connection

Agents route through the proxy by setting env vars:
```bash
export ANTHROPIC_BASE_URL=http://localhost:7701
export OPENAI_BASE_URL=http://localhost:7701
```

## TDD Enforcement

This codebase enforces TDD strictly:
- Write tests **before** implementation
- Each source file must have a corresponding `*.test.ts` file
- 80% minimum test coverage enforced in CI
- Tests live alongside source in `src/` or in a parallel `tests/` directory

## Post-Task Quality Gate

After completing each task, run these checks before committing:

```bash
npm run build        # TypeScript must compile with zero errors
npm test             # All tests must pass
npm run test:coverage  # Coverage must stay at or above 80%
npm run lint         # Zero lint errors
```

All four must be green. Do not commit if any check fails.

## Build Phases

Implement in order, committing after each phase is green:
1. **Phase 1 (MVP)**: ~~proxy + server + store + git-poller + dashboard + basic tests~~ DONE
2. **Phase 1.5 (Vendor-Agnostic Proxy)**: VendorConfig interface, vendor registry, per-request routing, Anthropic adapter
3. **Phase 2 (Polish)**: ~~`watchtower run` wrapper~~, filter tabs, ~~token usage~~, audio chime
4. **Phase 3 (History)**: SQLite state logging, prompt history, timeline
5. **Phase 4 (Extensibility)**: ~~POST /api/status~~, OpenAI + Gemini adapters, LAN access, tmux focus, worktree map
