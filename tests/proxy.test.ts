import {
  extractUserPrompt,
  extractTokenUsage,
  detectAgentType,
  resolveSessionId,
  classifyLastContent,
} from '../src/proxy'
import type { IncomingMessage } from 'http'

// ---------------------------------------------------------------------------
// extractUserPrompt
// ---------------------------------------------------------------------------

describe('extractUserPrompt', () => {
  it('returns the last user-role message content', () => {
    const body = {
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Fix the bug' },
        { role: 'assistant', content: 'Sure' },
        { role: 'user', content: 'Now add tests' },
      ],
    }
    expect(extractUserPrompt(body)).toBe('Now add tests')
  })

  it('returns null when no user message exists', () => {
    const body = { messages: [{ role: 'assistant', content: 'Hi' }] }
    expect(extractUserPrompt(body)).toBeNull()
  })

  it('returns null when messages is missing', () => {
    expect(extractUserPrompt({})).toBeNull()
  })

  it('handles content as array of text parts (Anthropic format)', () => {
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
    expect(extractUserPrompt(body)).toBe('Hello from array world')
  })

  it('returns null when messages array is empty', () => {
    expect(extractUserPrompt({ messages: [] })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// extractTokenUsage
// ---------------------------------------------------------------------------

describe('extractTokenUsage', () => {
  it('extracts input/output from Anthropic usage object', () => {
    const body = { usage: { input_tokens: 100, output_tokens: 200 } }
    expect(extractTokenUsage(body)).toEqual({ input: 100, output: 200 })
  })

  it('extracts input/output from OpenAI usage object', () => {
    const body = { usage: { prompt_tokens: 50, completion_tokens: 75 } }
    expect(extractTokenUsage(body)).toEqual({ input: 50, output: 75 })
  })

  it('returns null when usage is absent', () => {
    expect(extractTokenUsage({})).toBeNull()
  })

  it('returns null when usage fields are missing', () => {
    expect(extractTokenUsage({ usage: {} })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// detectAgentType
// ---------------------------------------------------------------------------

describe('detectAgentType', () => {
  function makeReq(headers: Record<string, string>): Partial<IncomingMessage> {
    return { headers }
  }

  it('detects claude from user-agent header', () => {
    expect(detectAgentType(makeReq({ 'user-agent': 'claude-code/1.0' }))).toBe('claude')
  })

  it('detects codex from user-agent header', () => {
    expect(detectAgentType(makeReq({ 'user-agent': 'codex-cli/0.9' }))).toBe('codex')
  })

  it('detects gemini from user-agent header', () => {
    expect(detectAgentType(makeReq({ 'user-agent': 'gemini-cli/2.0' }))).toBe('gemini')
  })

  it('returns unknown for unrecognised user-agent', () => {
    expect(detectAgentType(makeReq({ 'user-agent': 'curl/7.88' }))).toBe('unknown')
  })

  it('returns unknown when user-agent header is absent', () => {
    expect(detectAgentType(makeReq({}))).toBe('unknown')
  })
})

// ---------------------------------------------------------------------------
// resolveSessionId
// ---------------------------------------------------------------------------

describe('resolveSessionId', () => {
  function makeReq(headers: Record<string, string>): Partial<IncomingMessage> {
    return { headers }
  }

  it('uses X-Watchtower-Session header when present', () => {
    const req = makeReq({ 'x-watchtower-session': 'my-session' })
    expect(resolveSessionId(req, 'fallback-fingerprint')).toBe('my-session')
  })

  it('falls back to fingerprint when header is absent', () => {
    const req = makeReq({})
    expect(resolveSessionId(req, 'fp-abc123')).toBe('fp-abc123')
  })

  it('trims whitespace from header value', () => {
    const req = makeReq({ 'x-watchtower-session': '  trimmed  ' })
    expect(resolveSessionId(req, 'fallback')).toBe('trimmed')
  })
})

// ---------------------------------------------------------------------------
// classifyLastContent
// ---------------------------------------------------------------------------

describe('classifyLastContent', () => {
  it('returns "tool_use" when last content block is tool_use', () => {
    const chunks = [
      { type: 'content_block_start', content_block: { type: 'tool_use', id: 't1', name: 'bash' } },
      { type: 'content_block_stop' },
      { type: 'message_stop' },
    ]
    expect(classifyLastContent(chunks)).toBe('tool_use')
  })

  it('returns "text" when last content block is text', () => {
    const chunks = [
      { type: 'content_block_start', content_block: { type: 'text' } },
      { type: 'content_block_stop' },
      { type: 'message_stop' },
    ]
    expect(classifyLastContent(chunks)).toBe('text')
  })

  it('returns "text" when no content_block_start chunks exist', () => {
    expect(classifyLastContent([{ type: 'message_stop' }])).toBe('text')
  })

  it('returns "text" for empty chunk list', () => {
    expect(classifyLastContent([])).toBe('text')
  })

  it('picks the last content_block_start when multiple exist', () => {
    const chunks = [
      { type: 'content_block_start', content_block: { type: 'text' } },
      { type: 'content_block_start', content_block: { type: 'tool_use', id: 't2', name: 'read' } },
    ]
    expect(classifyLastContent(chunks)).toBe('tool_use')
  })
})
