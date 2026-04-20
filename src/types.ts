export type AgentType = "claude" | "codex" | "gemini" | "unknown";

export type AgentStatus = "working" | "needs_input" | "error" | "done";

export interface GitContext {
  repoRoot: string;
  repoName: string;
  branch: string;
  worktree: {
    path: string;
    shortName: string;
    isMainTree: boolean;
  } | null;
}

export interface Session {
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

export interface StatusPushPayload {
  session: string;
  status: AgentStatus;
  message?: string;
}
