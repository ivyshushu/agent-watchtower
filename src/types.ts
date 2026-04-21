export type AgentType = "claude" | "codex" | "gemini" | "unknown";

export type AgentStatus = "working" | "needs_input" | "error" | "done";

export type LastContentType = "text" | "tool_use";

export interface VendorConfig {
  readonly name: string;
  readonly agentType: AgentType;
  readonly upstreamBase: string;
  readonly isCompletionRequest: (url: string) => boolean;
  readonly extractUserPrompt: (body: Record<string, unknown>) => string | null;
  readonly extractTokenUsage: (body: Record<string, unknown>) => { input: number; output: number } | null;
  readonly classifyLastContent: (chunks: Record<string, unknown>[]) => LastContentType;
}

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
