import { useState, useEffect, useRef } from "react";

const AGENT_TYPES = {
  claude: { name: "Claude Code", color: "#E87B35", icon: "◈" },
  codex: { name: "Codex", color: "#10B981", icon: "◉" },
  gemini: { name: "Gemini CLI", color: "#6366F1", icon: "◆" },
};

const STATUS_CONFIG = {
  thinking: { label: "Thinking", color: "#F59E0B", bg: "rgba(245,158,11,0.12)", pulse: false },
  tool_use: { label: "Running Tool", color: "#3B82F6", bg: "rgba(59,130,246,0.12)", pulse: false },
  needs_input: { label: "Needs Input", color: "#EF4444", bg: "rgba(239,68,68,0.15)", pulse: true },
  generating: { label: "Generating", color: "#8B5CF6", bg: "rgba(139,92,246,0.12)", pulse: false },
  idle: { label: "Idle", color: "#6B7280", bg: "rgba(107,114,128,0.1)", pulse: false },
  error: { label: "Error", color: "#EF4444", bg: "rgba(239,68,68,0.12)", pulse: true },
  compacting: { label: "Compacting", color: "#F97316", bg: "rgba(249,115,22,0.12)", pulse: false },
  done: { label: "Done", color: "#10B981", bg: "rgba(16,185,129,0.12)", pulse: false },
};

// Worktree color palette — each worktree path gets a consistent color
const WORKTREE_COLORS = [
  { color: "#F472B6", bg: "rgba(244,114,182,0.12)" },
  { color: "#34D399", bg: "rgba(52,211,153,0.12)" },
  { color: "#60A5FA", bg: "rgba(96,165,250,0.12)" },
  { color: "#FBBF24", bg: "rgba(251,191,36,0.12)" },
  { color: "#A78BFA", bg: "rgba(167,139,250,0.12)" },
  { color: "#FB923C", bg: "rgba(251,146,60,0.12)" },
];

function getWorktreeColor(path) {
  if (!path) return null;
  let hash = 0;
  for (let i = 0; i < path.length; i++) hash = ((hash << 5) - hash + path.charCodeAt(i)) | 0;
  return WORKTREE_COLORS[Math.abs(hash) % WORKTREE_COLORS.length];
}

const MOCK_SESSIONS = [
  {
    id: "auth-refactor",
    name: "auth-refactor",
    agent: "claude",
    status: "needs_input",
    branch: "feat/oauth2-migration",
    repo: "myapp",
    cwd: "~/projects/myapp",
    worktree: ".worktrees/oauth2-migration",
    latestPrompt: "Refactor the OAuth2 flow to support PKCE and rotate refresh tokens",
    duration: 847,
    lines: [
      "  ⠿ Refactored OAuth2 token refresh logic",
      "  ⠿ Updated middleware chain in auth.ts",
      "  ✓ Tests passing (14/14)",
      "",
      "  I'd like to also update the session store to",
      "  use Redis instead of in-memory. This would",
      "  require adding a new dependency.",
      "",
      "  Shall I proceed? (y/n) █",
    ],
  },
  {
    id: "api-endpoints",
    name: "api-endpoints",
    agent: "claude",
    status: "tool_use",
    branch: "feat/rest-api-v2",
    repo: "myapp",
    cwd: "~/projects/myapp",
    worktree: ".worktrees/rest-api-v2",
    latestPrompt: "Add PATCH and DELETE endpoints for /users with validation + rate limiting",
    duration: 523,
    lines: [
      "  🔧 Using tool: Write file",
      "  → src/routes/users.ts",
      "  ",
      "  Adding PATCH /users/:id endpoint with",
      "  validation middleware and rate limiting...",
    ],
  },
  {
    id: "test-coverage",
    name: "test-coverage",
    agent: "codex",
    status: "generating",
    branch: "feat/test-suite",
    repo: "myapp",
    cwd: "~/projects/myapp",
    worktree: ".worktrees/test-suite",
    latestPrompt: "Write integration tests for the payment processing module",
    duration: 312,
    lines: [
      "  Generating integration tests for",
      "  payment processing module...",
      "",
      "  ✓ test_create_payment",
      "  ✓ test_refund_flow",
      "  ⠋ test_webhook_handler",
    ],
  },
  {
    id: "research-arch",
    name: "research-arch",
    agent: "gemini",
    status: "thinking",
    branch: "main",
    repo: "myapp",
    cwd: "~/projects/myapp",
    worktree: null,
    latestPrompt: "Analyze the codebase and recommend a microservice extraction strategy",
    duration: 178,
    lines: [
      "  ✦ Analyzing codebase architecture...",
      "  ",
      "  Reviewing dependency graph and module",
      "  boundaries for microservice extraction",
      "  recommendation...",
    ],
  },
  {
    id: "deploy-staging",
    name: "deploy-staging",
    agent: "claude",
    status: "error",
    branch: "release/v2.1",
    repo: "myapp",
    cwd: "~/projects/myapp",
    worktree: ".worktrees/release-v2.1",
    latestPrompt: "Build and deploy the staging Docker image for v2.1 release",
    duration: 91,
    lines: [
      "  ✗ Docker build failed",
      "",
      '  Error: Cannot find module "@myapp/shared"',
      "  at ModuleResolver.resolve (node:internal)",
      "",
      "  The shared package isn't being copied into",
      "  the Docker context. Need to fix .dockerignore",
    ],
  },
  {
    id: "docs-update",
    name: "docs-update",
    agent: "claude",
    status: "done",
    branch: "docs/api-reference",
    repo: "myapp",
    cwd: "~/projects/myapp",
    worktree: ".worktrees/api-reference",
    latestPrompt: "Generate OpenAPI spec and write the v2 migration guide",
    duration: 1204,
    lines: [
      "  ✓ Updated README.md",
      "  ✓ Generated OpenAPI spec (docs/api.yaml)",
      "  ✓ Added migration guide (docs/v2-migration.md)",
      "",
      "  All documentation tasks complete.",
      "  3 files changed, 847 insertions(+)",
    ],
  },
];

function formatDuration(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s}s`;
  return `${m}m ${s}s`;
}

function StatusBadge({ status }) {
  const config = STATUS_CONFIG[status] || STATUS_CONFIG.idle;
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "3px 10px",
        borderRadius: 20,
        fontSize: 11,
        fontWeight: 600,
        letterSpacing: "0.03em",
        color: config.color,
        background: config.bg,
        textTransform: "uppercase",
      }}
    >
      {config.pulse && (
        <span
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: config.color,
            animation: "pulse-dot 1.5s ease-in-out infinite",
          }}
        />
      )}
      {config.label}
    </span>
  );
}

function AgentIcon({ agent }) {
  const a = AGENT_TYPES[agent];
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 28,
        height: 28,
        borderRadius: 6,
        background: a.color + "18",
        color: a.color,
        fontSize: 14,
        fontWeight: 700,
        flexShrink: 0,
      }}
      title={a.name}
    >
      {a.icon}
    </span>
  );
}

function TerminalPreview({ lines }) {
  return (
    <div
      style={{
        background: "rgba(0,0,0,0.35)",
        borderRadius: 8,
        padding: "10px 12px",
        fontFamily: "'SF Mono', 'Fira Code', 'JetBrains Mono', monospace",
        fontSize: 11,
        lineHeight: 1.6,
        color: "rgba(255,255,255,0.72)",
        overflow: "hidden",
        maxHeight: 160,
        whiteSpace: "pre",
      }}
    >
      {lines.map((line, i) => (
        <div key={i} style={{ minHeight: 17.6 }}>
          {line}
        </div>
      ))}
    </div>
  );
}

function TimelineBar({ session }) {
  const states = [
    { status: "thinking", width: "15%" },
    { status: "tool_use", width: "25%" },
    { status: "thinking", width: "10%" },
    { status: session.status, width: "50%" },
  ];
  return (
    <div
      style={{
        display: "flex",
        height: 4,
        borderRadius: 2,
        overflow: "hidden",
        gap: 1,
        marginTop: 8,
      }}
    >
      {states.map((s, i) => (
        <div
          key={i}
          style={{
            width: s.width,
            background: STATUS_CONFIG[s.status]?.color || "#6B7280",
            opacity: 0.7,
            borderRadius: 1,
          }}
        />
      ))}
    </div>
  );
}

function SessionCard({ session, isExpanded, onToggle, onFocus }) {
  const statusConf = STATUS_CONFIG[session.status];
  const agentConf = AGENT_TYPES[session.agent];
  const needsAttention = session.status === "needs_input" || session.status === "error";

  return (
    <div
      onClick={onToggle}
      style={{
        background: needsAttention
          ? "rgba(255,255,255,0.06)"
          : "rgba(255,255,255,0.03)",
        border: `1px solid ${needsAttention ? statusConf.color + "40" : "rgba(255,255,255,0.06)"}`,
        borderRadius: 12,
        padding: 16,
        cursor: "pointer",
        transition: "all 0.2s ease",
        position: "relative",
        overflow: "hidden",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = "rgba(255,255,255,0.07)";
        e.currentTarget.style.borderColor = needsAttention
          ? statusConf.color + "60"
          : "rgba(255,255,255,0.12)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = needsAttention
          ? "rgba(255,255,255,0.06)"
          : "rgba(255,255,255,0.03)";
        e.currentTarget.style.borderColor = needsAttention
          ? statusConf.color + "40"
          : "rgba(255,255,255,0.06)";
      }}
    >
      {needsAttention && (
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 2,
            background: statusConf.color,
            animation: needsAttention ? "shimmer 2s ease-in-out infinite" : "none",
          }}
        />
      )}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <AgentIcon agent={session.agent} />
          <div>
            <div
              style={{
                fontWeight: 600,
                fontSize: 14,
                color: "rgba(255,255,255,0.92)",
                fontFamily: "'SF Mono', 'Fira Code', monospace",
              }}
            >
              {session.name}
            </div>
            <div
              style={{
                fontSize: 11,
                color: "rgba(255,255,255,0.4)",
                marginTop: 2,
              }}
            >
              {agentConf.name} · {formatDuration(session.duration)}
            </div>
          </div>
        </div>

        <StatusBadge status={session.status} />
      </div>

      <div
        style={{
          display: "flex",
          gap: 8,
          fontSize: 11,
          color: "rgba(255,255,255,0.4)",
          marginBottom: 8,
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span style={{ opacity: 0.6 }}>⎇</span> {session.branch}
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span style={{ opacity: 0.6 }}>▸</span> {session.cwd}
        </span>
        {session.worktree && (() => {
          const wt = getWorktreeColor(session.worktree);
          return (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "1px 8px",
                borderRadius: 4,
                border: `1px solid ${wt.color}30`,
                background: wt.bg,
                color: wt.color,
                fontSize: 10,
                fontWeight: 600,
                fontFamily: "'SF Mono', 'Fira Code', monospace",
                letterSpacing: "0.02em",
              }}
              title={`Worktree: ${session.cwd}/${session.worktree}`}
            >
              <svg width="10" height="10" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                <path d="M8 1v5M8 6L4 10M8 6l4 4M4 10v3M12 10v3M8 6v7" stroke={wt.color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              {session.worktree.replace('.worktrees/', '')}
            </span>
          );
        })()}
        {!session.worktree && (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "1px 8px",
              borderRadius: 4,
              border: "1px solid rgba(255,255,255,0.08)",
              background: "rgba(255,255,255,0.03)",
              color: "rgba(255,255,255,0.35)",
              fontSize: 10,
              fontWeight: 500,
              fontFamily: "'SF Mono', 'Fira Code', monospace",
            }}
          >
            main tree
          </span>
        )}
      </div>

      {/* Latest user prompt */}
      {session.latestPrompt && (
        <div
          style={{
            fontSize: 12,
            color: "rgba(255,255,255,0.55)",
            marginBottom: 10,
            lineHeight: 1.4,
            fontStyle: "italic",
            padding: "6px 10px",
            borderLeft: `2px solid ${agentConf.color}40`,
            background: "rgba(255,255,255,0.015)",
            borderRadius: "0 4px 4px 0",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: isExpanded ? "normal" : "nowrap",
          }}
        >
          <span style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", fontStyle: "normal", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", marginRight: 6 }}>
            prompt
          </span>
          {session.latestPrompt}
        </div>
      )}

      <TerminalPreview lines={isExpanded ? session.lines : session.lines.slice(-3)} />

      <TimelineBar session={session} />

      {isExpanded && (
        <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onFocus(session.id);
            }}
            style={{
              padding: "6px 14px",
              borderRadius: 6,
              border: "1px solid rgba(255,255,255,0.15)",
              background: "rgba(255,255,255,0.06)",
              color: "rgba(255,255,255,0.8)",
              fontSize: 12,
              fontWeight: 500,
              cursor: "pointer",
              transition: "all 0.15s",
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = "rgba(255,255,255,0.12)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "rgba(255,255,255,0.06)";
            }}
          >
            Focus in Terminal ↗
          </button>
          {session.status === "needs_input" && (
            <button
              onClick={(e) => e.stopPropagation()}
              style={{
                padding: "6px 14px",
                borderRadius: 6,
                border: "none",
                background: STATUS_CONFIG.needs_input.color,
                color: "#fff",
                fontSize: 12,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Respond →
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function StatsBar({ sessions }) {
  const counts = {};
  sessions.forEach((s) => {
    counts[s.status] = (counts[s.status] || 0) + 1;
  });
  const active = sessions.filter(
    (s) => !["idle", "done"].includes(s.status)
  ).length;
  const worktreeCount = sessions.filter((s) => s.worktree).length;
  const repos = new Set(sessions.map((s) => s.repo)).size;

  return (
    <div
      style={{
        display: "flex",
        gap: 16,
        padding: "12px 0",
        borderBottom: "1px solid rgba(255,255,255,0.06)",
        marginBottom: 20,
        flexWrap: "wrap",
      }}
    >
      <div
        style={{
          fontSize: 12,
          color: "rgba(255,255,255,0.5)",
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <span style={{ fontSize: 20, fontWeight: 700, color: "rgba(255,255,255,0.9)" }}>
          {sessions.length}
        </span>
        sessions
      </div>
      <div style={{ width: 1, background: "rgba(255,255,255,0.08)" }} />
      <div
        style={{
          fontSize: 12,
          color: "rgba(255,255,255,0.5)",
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <span style={{ fontSize: 20, fontWeight: 700, color: "#3B82F6" }}>
          {active}
        </span>
        active
      </div>
      <div style={{ width: 1, background: "rgba(255,255,255,0.08)" }} />
      <div
        style={{
          fontSize: 12,
          color: "rgba(255,255,255,0.5)",
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ opacity: 0.6 }}>
          <path d="M8 1v5M8 6L4 10M8 6l4 4M4 10v3M12 10v3M8 6v7" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
        <span style={{ color: "rgba(255,255,255,0.45)" }}>
          {worktreeCount} worktree{worktreeCount !== 1 ? 's' : ''} · {repos} repo{repos !== 1 ? 's' : ''}
        </span>
      </div>
      <div style={{ width: 1, background: "rgba(255,255,255,0.08)" }} />
      {Object.entries(counts).map(([status, count]) => (
        <div
          key={status}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            fontSize: 12,
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: STATUS_CONFIG[status]?.color || "#6B7280",
            }}
          />
          <span style={{ color: "rgba(255,255,255,0.45)" }}>
            {count} {STATUS_CONFIG[status]?.label?.toLowerCase()}
          </span>
        </div>
      ))}
    </div>
  );
}

export default function AgentWatchtower() {
  const [sessions, setSessions] = useState(MOCK_SESSIONS);
  const [expandedId, setExpandedId] = useState(null);
  const [filter, setFilter] = useState("all");
  const [connected, setConnected] = useState(true);
  const [time, setTime] = useState(Date.now());

  useEffect(() => {
    const interval = setInterval(() => {
      setTime(Date.now());
      setSessions((prev) =>
        prev.map((s) => ({
          ...s,
          duration: s.status !== "done" ? s.duration + 1 : s.duration,
        }))
      );
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const sorted = [...sessions].sort((a, b) => {
    const priority = { needs_input: 0, error: 1, tool_use: 2, thinking: 3, generating: 3, compacting: 4, idle: 5, done: 6 };
    return (priority[a.status] ?? 5) - (priority[b.status] ?? 5);
  });

  const filtered =
    filter === "all"
      ? sorted
      : filter === "attention"
        ? sorted.filter((s) => s.status === "needs_input" || s.status === "error")
        : sorted.filter((s) => s.agent === filter);

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#0C0C0E",
        color: "#fff",
        fontFamily:
          "'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      }}
    >
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,300;0,9..40,400;0,9..40,500;0,9..40,600;0,9..40,700&display=swap');
        @keyframes pulse-dot {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.4; transform: scale(0.8); }
        }
        @keyframes shimmer {
          0%, 100% { opacity: 0.6; }
          50% { opacity: 1; }
        }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        ::-webkit-scrollbar { width: 6px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); border-radius: 3px; }
      `}</style>

      <div style={{ maxWidth: 960, margin: "0 auto", padding: "32px 24px" }}>
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div
              style={{
                fontSize: 22,
                fontWeight: 700,
                letterSpacing: "-0.03em",
                color: "rgba(255,255,255,0.95)",
              }}
            >
              <span style={{ color: "#E87B35" }}>agent</span>
              <span style={{ opacity: 0.5 }}>watchtower</span>
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                padding: "3px 8px",
                borderRadius: 12,
                background: connected
                  ? "rgba(16,185,129,0.12)"
                  : "rgba(239,68,68,0.12)",
                fontSize: 10,
                fontWeight: 600,
                color: connected ? "#10B981" : "#EF4444",
                textTransform: "uppercase",
                letterSpacing: "0.05em",
              }}
            >
              <span
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: "50%",
                  background: connected ? "#10B981" : "#EF4444",
                }}
              />
              {connected ? "Live" : "Disconnected"}
            </div>
          </div>

          <div
            style={{
              fontSize: 11,
              color: "rgba(255,255,255,0.3)",
              fontFamily: "'SF Mono', monospace",
            }}
          >
            localhost:7700
          </div>
        </div>

        <StatsBar sessions={sessions} />

        {/* Filter tabs */}
        <div
          style={{
            display: "flex",
            gap: 4,
            marginBottom: 20,
            flexWrap: "wrap",
          }}
        >
          {[
            { key: "all", label: "All" },
            { key: "attention", label: "⚠ Needs Attention" },
            { key: "claude", label: "◈ Claude" },
            { key: "codex", label: "◉ Codex" },
            { key: "gemini", label: "◆ Gemini" },
          ].map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              style={{
                padding: "5px 12px",
                borderRadius: 6,
                border:
                  filter === f.key
                    ? "1px solid rgba(255,255,255,0.2)"
                    : "1px solid transparent",
                background:
                  filter === f.key
                    ? "rgba(255,255,255,0.08)"
                    : "transparent",
                color:
                  filter === f.key
                    ? "rgba(255,255,255,0.9)"
                    : "rgba(255,255,255,0.4)",
                fontSize: 12,
                fontWeight: 500,
                cursor: "pointer",
                transition: "all 0.15s",
              }}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Session grid */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(420, 1fr))",
            gap: 12,
          }}
        >
          {filtered.map((session) => (
            <SessionCard
              key={session.id}
              session={session}
              isExpanded={expandedId === session.id}
              onToggle={() =>
                setExpandedId(expandedId === session.id ? null : session.id)
              }
              onFocus={(id) =>
                alert(
                  `Would run: tmux switch-client -t ${id}\n\n(In production, this sends a POST to the local server which executes the tmux command)`
                )
              }
            />
          ))}
        </div>

        {filtered.length === 0 && (
          <div
            style={{
              textAlign: "center",
              padding: 60,
              color: "rgba(255,255,255,0.3)",
              fontSize: 14,
            }}
          >
            No sessions match this filter
          </div>
        )}

        {/* Footer */}
        <div
          style={{
            marginTop: 40,
            padding: "16px 0",
            borderTop: "1px solid rgba(255,255,255,0.06)",
            display: "flex",
            justifyContent: "space-between",
            fontSize: 11,
            color: "rgba(255,255,255,0.25)",
            fontFamily: "'SF Mono', monospace",
          }}
        >
          <span>SSE connected · polling every 1.5s</span>
          <span>
            push status → curl -X POST localhost:7700/api/status
          </span>
        </div>
      </div>
    </div>
  );
}
