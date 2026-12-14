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
        async create(request: { max_tokens?: number; extra_body?: { enable_thinking?: boolean } }) {
          library.requests.push(request)
          await acquire()
          interrupted = false
          const length = request.max_tokens ?? 30
          return (async function* () {
            // Asked not to think, WebLLM writes an empty pair of thinking tags
            // into the reply itself, and they are the first thing it streams.
            if (request.extra_body?.enable_thinking === false) {
              yield { choices: [{ delta: { content: '<think>\n\n</think>\n\n' } }] }
            }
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

const library = vi.hoisted(() => ({
  engine: null as unknown,
  /** What the worker asked the library for, in order. */
  loads: [] as Array<{ modelId: string; models: Array<{ model_id: string; model: string; model_lib: string }> }>,
  probes: [] as Array<{ modelId: string; models: string[] }>,
  requests: [] as Array<Record<string, unknown>>,
}))

/** The two models of WebLLM's own that the abliterated builds are made from, as its list has them. */
const WEBLLM_LIST = [
  { model: 'https://huggingface.co/mlc-ai/Llama-3.2-1B-Instruct-q4f32_1-MLC', model_id: 'Llama-3.2-1B-Instruct-q4f32_1-MLC', model_lib: 'llama-1b.wasm' },
  { model: 'https://huggingface.co/mlc-ai/Qwen3-0.6B-q4f32_1-MLC', model_id: 'Qwen3-0.6B-q4f32_1-MLC', model_lib: 'qwen3-0.6b.wasm' },
  { model: 'https://huggingface.co/mlc-ai/Qwen3-1.7B-q4f32_1-MLC', model_id: 'Qwen3-1.7B-q4f32_1-MLC', model_lib: 'qwen3-1.7b.wasm' },
]

vi.mock('@mlc-ai/web-llm', () => ({
  prebuiltAppConfig: { model_list: WEBLLM_LIST },
  hasModelInCache: async (modelId: string, appConfig?: { model_list: Array<{ model_id: string }> }) => {
    library.probes.push({ modelId, models: (appConfig?.model_list ?? []).map((record) => record.model_id) })
    return true
  },
  CreateMLCEngine: async (modelId: string, options?: { appConfig?: { model_list: (typeof library.loads)[number]['models'] } }) => {
    library.loads.push({ modelId, models: options?.appConfig?.model_list ?? [] })
    return library.engine
  },
}))

/** The worker module, loaded into a stand-in for the worker's global scope. */
async function startWorker(modelId = 'stand-in', build?: { modelId: string; weights: string; madeFrom: string }) {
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
  send({ type: 'load', modelId, ...(build ? { build } : {}) })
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

/**
 * The abliterated models are not in WebLLM's list: the worker has to put them
 * there, with the library of the model each was made from, every time it asks
 * WebLLM about a model. Asked without them, WebLLM answers that there is no
 * such model, which a visitor would meet as a download that fails at once.
 */
describe('the engine worker and the models WebLLM does not list', () => {
  const ABLITERATED = 'Qwen3-0.6B-abliterated-q4f32_1-MLC'

  beforeEach(() => {
    vi.resetModules()
    library.engine = standInEngine()
    library.loads.length = 0
    library.probes.length = 0
    library.requests.length = 0
  })
  afterEach(() => vi.unstubAllGlobals())

  it('loads one by a list that has it, with the library of the model it was made from', async () => {
    await startWorker(ABLITERATED)

    expect(library.loads).toHaveLength(1)
    const record = library.loads[0]!.models.find((model) => model.model_id === ABLITERATED)
    expect(record?.model).toMatch(/^https:\/\/huggingface\.co\/truthcoder\/TC-Mini\/resolve\/[0-9a-f]{40}\//)
    expect(record?.model_lib).toBe('qwen3-0.6b.wasm')
  })

  it('loads a standard model by the same list, which still has every model of WebLLM’s', async () => {
    await startWorker('Llama-3.2-1B-Instruct-q4f32_1-MLC')

    const ids = library.loads[0]!.models.map((model) => model.model_id)
    for (const model of WEBLLM_LIST) expect(ids).toContain(model.model_id)
  })

  it('looks for one on disk by that list too', async () => {
    const worker = await startWorker()

    const answered = worker.until('cached')
    worker.send({ type: 'probe', modelIds: [ABLITERATED] })
    expect(await answered).toEqual({ type: 'cached', modelIds: [ABLITERATED] })
    expect(library.probes.at(-1)).toMatchObject({ modelId: ABLITERATED })
    expect(library.probes.at(-1)!.models).toContain(ABLITERATED)
  })

  it('asks a model that thinks aloud to answer straight away', async () => {
    const worker = await startWorker(ABLITERATED)

    const done = worker.until('done')
    worker.send(ask('one', 3))
    expect(await done).toEqual({ type: 'done' })
    expect(library.requests.at(-1)).toMatchObject({ extra_body: { enable_thinking: false } })
  })

  it('shows the answer of such a model, and not the tags WebLLM opens it with', async () => {
    const worker = await startWorker(ABLITERATED)

    const done = worker.until('done')
    worker.send(ask('one', 3))
    expect(await done).toEqual({ type: 'done' })
    const shown = worker.events.flatMap((event) => (event.type === 'token' ? [event.text] : [])).join('')
    expect(shown).toBe('w0 w1 w2 ')
  })

  it('asks nothing of the kind of a model that does not', async () => {
    const worker = await startWorker('Llama-3.2-1B-Instruct-q4f32_1-MLC')

    const done = worker.until('done')
    worker.send(ask('one', 3))
    expect(await done).toEqual({ type: 'done' })
    expect(library.requests.at(-1)).not.toHaveProperty('extra_body')
  })
})

/**
 * A model from an address the visitor gave. The page remembers it and the
 * worker cannot read what the page remembers, so the worker is told of it with
 * each question it is asked about it.
 */
describe('the engine worker and a model from an address', () => {
  const CUSTOM = {
    modelId: 'hf:someone/Thing-MLC@0123456789abcdef0123456789abcdef01234567',
    weights: 'https://huggingface.co/someone/Thing-MLC/resolve/0123456789abcdef0123456789abcdef01234567/',
    madeFrom: 'Qwen3-1.7B-q4f32_1-MLC',
  }

  beforeEach(() => {
    vi.resetModules()
    library.engine = standInEngine()
    library.loads.length = 0
    library.probes.length = 0
    library.requests.length = 0
  })
  afterEach(() => vi.unstubAllGlobals())

  it('loads it by a list that has it, with the library of the model it is made from', async () => {
    await startWorker(CUSTOM.modelId, CUSTOM)

    const record = library.loads[0]!.models.find((model) => model.model_id === CUSTOM.modelId)
    expect(record?.model).toBe(CUSTOM.weights)
    expect(record?.model_lib).toBe('qwen3-1.7b.wasm')
  })

  it('looks for it on disk by that list too', async () => {
    const worker = await startWorker()

    const answered = worker.until('cached')
    worker.send({ type: 'probe', modelIds: [CUSTOM.modelId], builds: [CUSTOM] })
    expect(await answered).toEqual({ type: 'cached', modelIds: [CUSTOM.modelId] })
    expect(library.probes.at(-1)!.models).toContain(CUSTOM.modelId)
  })

  it('asks it not to think aloud when it is made from a model that does', async () => {
    const worker = await startWorker(CUSTOM.modelId, CUSTOM)

    const done = worker.until('done')
    worker.send(ask('one', 3))
    expect(await done).toEqual({ type: 'done' })
    expect(library.requests.at(-1)).toMatchObject({ extra_body: { enable_thinking: false } })
  })

  it('does not ask that of one made from a model that does not', async () => {
    const llama = { ...CUSTOM, madeFrom: 'Llama-3.2-1B-Instruct-q4f32_1-MLC' }
    const worker = await startWorker(llama.modelId, llama)

    const done = worker.until('done')
    worker.send(ask('one', 3))
    expect(await done).toEqual({ type: 'done' })
    expect(library.requests.at(-1)).not.toHaveProperty('extra_body')
  })
})
