/**
 * Stop, then send.
 *
 * WebLLM holds a lock for the length of a reply and frees it in one place: the
 * last line of the stream it hands back (`asyncGenerate` in @mlc-ai/web-llm
 * ends with `lock.release()`, and there is no `finally`). A stream abandoned
 * half-read never gets there. The worker used to `break` out of its read loop
 * when Stop was pressed, so the next message waited on that lock for ever: the
 * composer stuck on "Stop" and nothing answered until the page was reloaded.
 *
 * The engine below is a stand-in that keeps that contract and one other, which
 * matters for the same reason: a request to interrupt is forgotten if it
 * arrives before the reply has started, because the flag is cleared as a reply
 * starts. Both were read out of the library and the hang was first reproduced
 * against the library's own engine and lock, with only the GPU stood in for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineEvent, WorkerCommand } from '../lib/engine-protocol'

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1))

function standInEngine() {
  let held = false
  let interrupted = false
  const waiting: Array<() => void> = []
  const acquire = () =>
    new Promise<void>((resolve) => {
      if (held) waiting.push(resolve)
      else {
        held = true
        resolve()
      }
    })
  const release = () => {
    const next = waiting.shift()
    if (next) next()
    else held = false
  }

  return {
    lockHeld: () => held,
    chat: {
      completions: {
        async create(request: { max_tokens?: number }) {
          await acquire()
          interrupted = false
          const length = request.max_tokens ?? 30
          return (async function* () {
            for (let i = 0; i < length && !interrupted; i += 1) {
              await tick()
              yield { choices: [{ delta: { content: `w${i} ` } }] }
            }
            yield { choices: [{ delta: {}, finish_reason: interrupted ? 'abort' : 'stop' }] }
            // Reached only by a reader that reads to the end.
            release()
          })()
        },
      },
    },
    async interruptGenerate() {
      interrupted = true
    },
    async unload() {},
  }
}

const library = vi.hoisted(() => ({ engine: null as unknown }))

vi.mock('@mlc-ai/web-llm', () => ({
  hasModelInCache: async () => true,
  CreateMLCEngine: async () => library.engine,
}))

/** The worker module, loaded into a stand-in for the worker's global scope. */
async function startWorker() {
  const events: EngineEvent[] = []
  const waiters: Array<{ type: EngineEvent['type']; resolve: (event: EngineEvent) => void }> = []
  const scope = {
    onmessage: null as null | ((event: { data: WorkerCommand }) => void),
    postMessage(event: EngineEvent) {
      events.push(event)
      const index = waiters.findIndex((waiter) => waiter.type === event.type)
      if (index !== -1) waiters.splice(index, 1)[0]!.resolve(event)
    },
  }
  vi.stubGlobal('self', scope)
  await import('./engine.worker')

  const until = (type: EngineEvent['type'], ms = 1500): Promise<EngineEvent | 'never arrived'> =>
    Promise.race([
      new Promise<EngineEvent>((resolve) => waiters.push({ type, resolve })),
      new Promise<'never arrived'>((resolve) => setTimeout(() => resolve('never arrived'), ms)),
    ])
  const send = (data: WorkerCommand) => scope.onmessage!({ data })
  const tokens = () => events.filter((event) => event.type === 'token').length

  const ready = until('ready')
  send({ type: 'load', modelId: 'stand-in' })
  expect(await ready).toEqual({ type: 'ready' })

  return { events, send, until, tokens }
}

const ask = (text: string, maxTokens?: number): WorkerCommand => ({
  type: 'generate',
  messages: [{ role: 'user', content: text }],
  contextWindow: 4096,
  ...(maxTokens ? { maxTokens } : {}),
})

describe('the engine worker, around Stop', () => {
  let engine: ReturnType<typeof standInEngine>

  beforeEach(() => {
    vi.resetModules()
    engine = standInEngine()
    library.engine = engine
  })
  afterEach(() => vi.unstubAllGlobals())

  it('answers two messages in a row when nobody presses Stop', async () => {
    const worker = await startWorker()

    let done = worker.until('done')
    worker.send(ask('one', 5))
    expect(await done).toEqual({ type: 'done' })

    done = worker.until('done')
    worker.send(ask('two', 5))
    expect(await done).toEqual({ type: 'done' })
    expect(worker.tokens()).toBe(10)
  })

  it('answers the message sent after a reply was stopped', async () => {
    const worker = await startWorker()

    let done = worker.until('done')
    const firstToken = worker.until('token')
    worker.send(ask('one', 2000))
    await firstToken
    worker.send({ type: 'stop' })
    expect(await done).toEqual({ type: 'done' })
    expect(engine.lockHeld()).toBe(false)

    const shown = worker.tokens()
    done = worker.until('done')
    worker.send(ask('two', 5))
    expect(await done).toEqual({ type: 'done' })
    expect(worker.tokens() - shown).toBe(5)
  })

  it('shows nothing more once Stop is pressed, and stops soon', async () => {
    const worker = await startWorker()

    const done = worker.until('done', 600)
    const firstToken = worker.until('token')
    worker.send(ask('a long one', 5000)) // five seconds if it were left to run
    await firstToken
    worker.send({ type: 'stop' })
    const shownAtStop = worker.tokens()

    expect(await done).toEqual({ type: 'done' })
    expect(worker.tokens()).toBe(shownAtStop)
  })

  it('hears a Stop that lands before the reply has started', async () => {
    const worker = await startWorker()

    const done = worker.until('done', 600)
    worker.send(ask('a long one', 5000))
    worker.send({ type: 'stop' }) // before the engine has taken its lock, let alone produced a token

    expect(await done).toEqual({ type: 'done' })
    expect(worker.tokens()).toBe(0)
    expect(engine.lockHeld()).toBe(false)
  })
})
