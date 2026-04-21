import type { IncomingMessage } from 'http'
import type { VendorConfig } from '../src/types'

// These will be imported from src/vendors.ts once it exists
import {
  ANTHROPIC_CONFIG,
  VENDOR_REGISTRY,
  resolveVendor,
} from '../src/vendors'

// ---------------------------------------------------------------------------
// resolveVendor
// ---------------------------------------------------------------------------

describe('resolveVendor', () => {
  function makeReq(headers: Record<string, string>): Partial<IncomingMessage> {
    return { headers }
  }

  it('returns Anthropic config for claude user-agent', () => {
    const vendor = resolveVendor(makeReq({ 'user-agent': 'claude-code/1.0' }))
    expect(vendor).not.toBeNull()
    expect(vendor!.name).toBe('anthropic')
    expect(vendor!.agentType).toBe('claude')
  })

  it('returns null for unknown user-agent', () => {
    expect(resolveVendor(makeReq({ 'user-agent': 'curl/7.88' }))).toBeNull()
  })

  it('returns null when user-agent header is absent', () => {
    expect(resolveVendor(makeReq({}))).toBeNull()
  })

  it('respects X-Watchtower-Vendor header over user-agent', () => {
    const vendor = resolveVendor(makeReq({
      'user-agent': 'some-unknown-agent/1.0',
      'x-watchtower-vendor': 'anthropic',
    }))
    expect(vendor).not.toBeNull()
    expect(vendor!.name).toBe('anthropic')
  })

  it('returns null for unknown X-Watchtower-Vendor value', () => {
    expect(resolveVendor(makeReq({
      'x-watchtower-vendor': 'nonexistent',
    }))).toBeNull()
  })

  it('uses custom registry when provided', () => {
    const custom: VendorConfig = {
      name: 'custom',
      agentType: 'unknown',
      upstreamBase: 'https://custom.example.com',
      isCompletionRequest: () => true,
      extractUserPrompt: () => null,
      extractTokenUsage: () => null,
      classifyLastContent: () => 'text',
    }
    const vendor = resolveVendor(
      makeReq({ 'x-watchtower-vendor': 'custom' }),
      [custom]
    )
    expect(vendor).not.toBeNull()
    expect(vendor!.name).toBe('custom')
  })
})

// ---------------------------------------------------------------------------
// ANTHROPIC_CONFIG
// ---------------------------------------------------------------------------

describe('ANTHROPIC_CONFIG', () => {
  it('has correct name and agentType', () => {
    expect(ANTHROPIC_CONFIG.name).toBe('anthropic')
    expect(ANTHROPIC_CONFIG.agentType).toBe('claude')
    expect(ANTHROPIC_CONFIG.upstreamBase).toBe('https://api.anthropic.com')
  })
})

// ---------------------------------------------------------------------------
// ANTHROPIC_CONFIG.isCompletionRequest
// ---------------------------------------------------------------------------

describe('ANTHROPIC_CONFIG.isCompletionRequest', () => {
  it('returns true for /v1/messages', () => {
    expect(ANTHROPIC_CONFIG.isCompletionRequest('/v1/messages')).toBe(true)
  })

  it('returns true for /v1/messages with query params', () => {
    expect(ANTHROPIC_CONFIG.isCompletionRequest('/v1/messages?beta=true')).toBe(true)
  })

  it('returns false for /v1/models', () => {
    expect(ANTHROPIC_CONFIG.isCompletionRequest('/v1/models')).toBe(false)
  })

  it('returns false for health check paths', () => {
    expect(ANTHROPIC_CONFIG.isCompletionRequest('/health')).toBe(false)
  })

  it('returns false for empty string', () => {
    expect(ANTHROPIC_CONFIG.isCompletionRequest('')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// ANTHROPIC_CONFIG.extractUserPrompt
// ---------------------------------------------------------------------------

describe('ANTHROPIC_CONFIG.extractUserPrompt', () => {
  it('returns the last user-role message content', () => {
    const body = {
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Fix the bug' },
        { role: 'assistant', content: 'Sure' },
        { role: 'user', content: 'Now add tests' },
      ],
    }
    expect(ANTHROPIC_CONFIG.extractUserPrompt(body)).toBe('Now add tests')
  })

  it('returns null when no user message exists', () => {
    const body = { messages: [{ role: 'assistant', content: 'Hi' }] }
    expect(ANTHROPIC_CONFIG.extractUserPrompt(body)).toBeNull()
  })

  it('returns null when messages is missing', () => {
    expect(ANTHROPIC_CONFIG.extractUserPrompt({})).toBeNull()
  })

  it('handles content as array of text parts', () => {
    const body = {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Hello from array' },
            { type: 'text', text: ' world' },
          ],
        },
      ],
    }
    expect(ANTHROPIC_CONFIG.extractUserPrompt(body)).toBe('Hello from array world')
  })
})

// ---------------------------------------------------------------------------
// ANTHROPIC_CONFIG.extractTokenUsage
// ---------------------------------------------------------------------------

describe('ANTHROPIC_CONFIG.extractTokenUsage', () => {
  it('extracts input/output from Anthropic usage object', () => {
    const body = { usage: { input_tokens: 100, output_tokens: 200 } }
    expect(ANTHROPIC_CONFIG.extractTokenUsage(body)).toEqual({ input: 100, output: 200 })
  })

  it('returns null for OpenAI usage format', () => {
    const body = { usage: { prompt_tokens: 50, completion_tokens: 75 } }
    expect(ANTHROPIC_CONFIG.extractTokenUsage(body)).toBeNull()
  })

  it('returns null when usage is absent', () => {
    expect(ANTHROPIC_CONFIG.extractTokenUsage({})).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// ANTHROPIC_CONFIG.classifyLastContent
// ---------------------------------------------------------------------------

describe('ANTHROPIC_CONFIG.classifyLastContent', () => {
  it('returns "tool_use" when last content block is tool_use', () => {
    const chunks = [
      { type: 'content_block_start', content_block: { type: 'tool_use', id: 't1', name: 'bash' } },
      { type: 'content_block_stop' },
      { type: 'message_stop' },
    ]
    expect(ANTHROPIC_CONFIG.classifyLastContent(chunks)).toBe('tool_use')
  })

  it('returns "text" when last content block is text', () => {
    const chunks = [
      { type: 'content_block_start', content_block: { type: 'text' } },
      { type: 'content_block_stop' },
    ]
    expect(ANTHROPIC_CONFIG.classifyLastContent(chunks)).toBe('text')
  })

  it('returns "text" for empty chunk list', () => {
    expect(ANTHROPIC_CONFIG.classifyLastContent([])).toBe('text')
  })

  it('picks the last content_block_start when multiple exist', () => {
    const chunks = [
      { type: 'content_block_start', content_block: { type: 'text' } },
      { type: 'content_block_start', content_block: { type: 'tool_use', id: 't2', name: 'read' } },
    ]
    expect(ANTHROPIC_CONFIG.classifyLastContent(chunks)).toBe('tool_use')
  })
})

// ---------------------------------------------------------------------------
// VENDOR_REGISTRY
// ---------------------------------------------------------------------------

describe('VENDOR_REGISTRY', () => {
  it('contains Anthropic config', () => {
    expect(VENDOR_REGISTRY.some((v) => v.name === 'anthropic')).toBe(true)
  })

  it('is frozen (immutable)', () => {
    expect(Object.isFrozen(VENDOR_REGISTRY)).toBe(true)
  })
})
