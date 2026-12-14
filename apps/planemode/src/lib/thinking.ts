/**
 * Takes the thinking off the front of a reply as it streams.
 *
 * Qwen3 writes its reasoning between `<think>` and `</think>` before it
 * answers. The worker asks it not to reason (see `thinksAloud` in tiers.ts),
 * and WebLLM does that by writing the pair itself, empty, at the start of the
 * reply. They are part of the reply from then on, so they are the first thing
 * it streams back: left alone, every answer would open with a tag and two
 * blank lines.
 *
 * A reply arrives in pieces cut anywhere, a tag included. So nothing is shown
 * until it is known whether the reply starts with thinking, and from the end
 * of the thinking on (or from the start, if there is none) it is passed along
 * untouched. Only the front is looked at: a tag further in is the model's own
 * words.
 */

const OPEN = '<think>'
const CLOSE = '</think>'

export interface Reply {
  /** A piece of the reply, as it arrived. Returns what to show of it now. */
  push(text: string): string
  /** The reply is over. Returns what was held back and should still be shown. */
  end(): string
}

export function withoutThinking(): Reply {
  /**
   * start     not known yet what the reply begins with
   * thinking  inside the reasoning, which is not shown
   * after     the reasoning is over, and the blank space before the answer is not shown either
   * answer    everything is shown as it comes
   */
  let state: 'start' | 'thinking' | 'after' | 'answer' = 'start'
  /** What has arrived and has neither been shown nor been given up on. */
  let held = ''

  return {
    push(text) {
      if (state === 'answer') return text
      if (state === 'after') {
        const answer = text.trimStart()
        if (answer) state = 'answer'
        return answer
      }

      held += text
      if (state === 'start') {
        const front = held.trimStart()
        // Too short to tell: it could still turn out to be the opening tag.
        if (front.length < OPEN.length && OPEN.startsWith(front)) return ''
        if (!front.startsWith(OPEN)) {
          const all = held
          held = ''
          state = 'answer'
          return all
        }
        state = 'thinking'
        held = front.slice(OPEN.length)
      }

      const close = held.indexOf(CLOSE)
      if (close === -1) {
        // The reasoning itself is dropped. Its last few letters are kept, in
        // case they are the start of a closing tag that the next piece ends.
        held = held.slice(-(CLOSE.length - 1))
        return ''
      }
      const answer = held.slice(close + CLOSE.length).trimStart()
      held = ''
      state = answer ? 'answer' : 'after'
      return answer
    },

    end() {
      // A reply that ended before it was known what it began with is shown as
      // it is. One that ended while still thinking has nothing to show.
      const left = state === 'start' ? held : ''
      held = ''
      return left
    },
  }
}
