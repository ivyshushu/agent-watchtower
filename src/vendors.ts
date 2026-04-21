import type { IncomingMessage } from 'http'
import type { VendorConfig, LastContentType } from './types'

// ---------------------------------------------------------------------------
// Anthropic wire-format adapters
// ---------------------------------------------------------------------------

function anthropicExtractUserPrompt(body: Record<string, unknown>): string | null {
  const messages = body.messages
  if (!Array.isArray(messages) || messages.length === 0) return null

  const userMessages = messages.filter(
    (m: unknown) => typeof m === 'object' && m !== null && (m as Record<string, unknown>).role === 'user'
  )
  if (userMessages.length === 0) return null

  const last = userMessages[userMessages.length - 1] as Record<string, unknown>
  const content = last.content

  if (typeof content === 'string') return content

  if (Array.isArray(content)) {
    return content
      .filter((c: unknown) => typeof c === 'object' && c !== null && (c as Record<string, unknown>).type === 'text')
      .map((c: unknown) => ((c as Record<string, unknown>).text as string) ?? '')
      .join('')
  }

  return null
}

function anthropicExtractTokenUsage(
  body: Record<string, unknown>
): { input: number; output: number } | null {
  const usage = body.usage as Record<string, unknown> | undefined
  if (!usage) return null

  if (typeof usage.input_tokens === 'number' && typeof usage.output_tokens === 'number') {
    return { input: usage.input_tokens, output: usage.output_tokens }
  }

  return null
}

function anthropicClassifyLastContent(chunks: Record<string, unknown>[]): LastContentType {
  const starts = chunks.filter((c) => c.type === 'content_block_start')
  if (starts.length === 0) return 'text'

  const last = starts[starts.length - 1]
  const block = last.content_block as Record<string, unknown> | undefined
  return block?.type === 'tool_use' ? 'tool_use' : 'text'
}

function anthropicIsCompletionRequest(url: string): boolean {
  return url.startsWith('/v1/messages')
}

// ---------------------------------------------------------------------------
// Vendor configs
// ---------------------------------------------------------------------------

export const ANTHROPIC_CONFIG: VendorConfig = Object.freeze({
  name: 'anthropic',
  agentType: 'claude' as const,
  upstreamBase: 'https://api.anthropic.com',
  isCompletionRequest: anthropicIsCompletionRequest,
  extractUserPrompt: anthropicExtractUserPrompt,
  extractTokenUsage: anthropicExtractTokenUsage,
  classifyLastContent: anthropicClassifyLastContent,
})

// Add OpenAI and Gemini configs here in future phases.

export const VENDOR_REGISTRY: ReadonlyArray<VendorConfig> = Object.freeze([
  ANTHROPIC_CONFIG,
])

// ---------------------------------------------------------------------------
// Vendor resolution
// ---------------------------------------------------------------------------

/**
 * Resolve a VendorConfig from the request headers.
 *
 * Priority:
 *   1. X-Watchtower-Vendor header (explicit override)
 *   2. User-Agent substring matching
 *   3. null (unknown vendor)
 *
 * An optional custom registry can be provided for testing or extensibility.
 */
export function resolveVendor(
  req: Partial<IncomingMessage>,
  registry: ReadonlyArray<VendorConfig> = VENDOR_REGISTRY
): VendorConfig | null {
  // Priority 1: explicit vendor header
  const vendorHeader = (req.headers?.['x-watchtower-vendor'] ?? '').toString().toLowerCase().trim()
  if (vendorHeader) {
    return registry.find((v) => v.name === vendorHeader) ?? null
  }

  // Priority 2: user-agent substring matching
  const ua = (req.headers?.['user-agent'] ?? '').toLowerCase()
  if (ua.includes('claude')) return registry.find((v) => v.name === 'anthropic') ?? null

  // Future: add codex/gemini matching here when their configs exist.

  return null
}
