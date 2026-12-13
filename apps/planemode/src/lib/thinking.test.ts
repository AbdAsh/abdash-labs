import { describe, expect, it } from 'vitest'
import { withoutThinking } from './thinking'

/** What a visitor is shown of a reply that arrives in these pieces. */
function shown(...pieces: string[]): string {
  const reply = withoutThinking()
  return pieces.map((piece) => reply.push(piece)).join('') + reply.end()
}

/**
 * Qwen3 writes its reasoning between <think> and </think> before it answers.
 * Asked not to reason, WebLLM still opens the reply with the pair, empty:
 * it writes them into the reply itself (`emptyThinkingBlockStr` in
 * @mlc-ai/web-llm), so they come back as the first thing streamed.
 */
describe('a reply with its thinking taken off the front', () => {
  it('starts at the answer when the thinking is empty, as WebLLM sends it', () => {
    expect(shown('<think>\n\n</think>\n\nHello there.')).toBe('Hello there.')
  })

  it('does the same however the reply is cut into pieces', () => {
    expect(shown('<th', 'ink>\n', '\n</thi', 'nk>', '\n\n', 'Hello', ' there.')).toBe('Hello there.')
    expect(shown('<think>\n\n</think>', '\n\nHello there.')).toBe('Hello there.')
  })

  it('shows nothing until it knows what the reply starts with, and then all of it', () => {
    const reply = withoutThinking()
    expect(reply.push('<')).toBe('')
    expect(reply.push('b>bold</b> and')).toBe('<b>bold</b> and')
    expect(reply.push(' more')).toBe(' more')
  })

  it('leaves alone a reply that does not think', () => {
    expect(shown('Hello', ' there.')).toBe('Hello there.')
    expect(shown('  indented', ' text')).toBe('  indented text')
  })

  it('takes real reasoning off too, should the model reason all the same', () => {
    expect(shown('<think>\nThe user greets me.', ' I greet back.\n</think>\n\n', 'Hello!')).toBe('Hello!')
  })

  it('keeps what comes after the first answer, tags and blank lines and all', () => {
    expect(shown('<think>\n\n</think>\n\nOne.\n\nTwo </think> three.')).toBe('One.\n\nTwo </think> three.')
  })

  it('shows nothing of a reply that was cut off while still thinking', () => {
    expect(shown('<think>\nThe user', ' greets me')).toBe('')
  })

  it('does not swallow a reply that was only ever the start of something else', () => {
    expect(shown('<')).toBe('<')
    expect(shown('<thin')).toBe('<thin')
  })

  it('looks past blank space in front of the thinking', () => {
    expect(shown('\n', '<think>\n\n</think>\n\nHi.')).toBe('Hi.')
  })
})
