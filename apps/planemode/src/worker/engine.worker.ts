/// <reference lib="webworker" />
import {
  CreateMLCEngine,
  hasModelInCache,
  prebuiltAppConfig,
  type MLCEngineInterface,
  type InitProgressReport,
} from '@mlc-ai/web-llm'
import { withOwnBuilds } from '../lib/builds'
import {
  describeEngineError,
  isFatal,
  parseLoadProgress,
  type BuildOf,
  type ChatMessage,
  type EngineEvent,
  type WorkerCommand,
} from '../lib/engine-protocol'
import { asksNotToThink } from '../lib/models'
import { withoutThinking } from '../lib/thinking'
import { TIERS } from '../lib/tiers'

/**
 * The WebLLM engine, kept off the UI thread.
 *
 * Weights are fetched by WebLLM from the HuggingFace CDN. See ../lib/tiers.ts
 * for why self-hosting is neither possible nor desirable.
 */

/**
 * The models WebLLM is asked about: its own list, left as it is, and after it
 * the builds it does not list (see ../lib/builds.ts). Those are the ones the
 * app puts forward, and any the page tells the worker of: a model a visitor
 * looked up by its address. Every question to WebLLM about a model goes with
 * this list, or such a build is a model it has never heard of.
 */
function modelsWith(told: BuildOf[] = []) {
  return withOwnBuilds(prebuiltAppConfig, [
    ...TIERS,
    ...told.map((build) => ({ modelId: build.modelId, build: { weights: build.weights, madeFrom: build.madeFrom } })),
  ])
}

let engine: MLCEngineInterface | null = null
let loadedModelId: string | null = null
/** The WebLLM model the loaded one is made from, when the worker was told of it as a build. */
let loadedMadeFrom: string | null = null
let abort: AbortController | null = null
let loading = false

function post(event: EngineEvent): void {
  ;(self as unknown as DedicatedWorkerGlobalScope).postMessage(event)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Answers "is this model already on disk?" without loading anything.
 *
 * This is what turns a return visit from "Download 0.70 GB and start" — which
 * would be a lie — into a straight load from cache. A model whose cache is only
 * partly written answers false, which is correct: it still needs the network.
 */
async function probe(modelIds: string[], builds?: BuildOf[]): Promise<void> {
  const appConfig = modelsWith(builds)
  const cached: string[] = []
  for (const modelId of modelIds) {
    try {
      if (await hasModelInCache(modelId, appConfig)) cached.push(modelId)
    } catch {
      // A missing or half-written cache manifest throws. Absent, then.
    }
  }
  post({ type: 'cached', modelIds: cached })
}

async function load(modelId: string, build?: BuildOf): Promise<void> {
  if (loadedModelId === modelId && engine) {
    post({ type: 'ready' })
    return
  }
  if (loading) {
    post({ type: 'error', message: 'A model is already loading.' })
    return
  }

  loading = true
  try {
    // A half-initialised engine from a previous failed attempt holds GPU memory
    // the new one needs, so it goes first.
    if (engine) {
      await engine.unload().catch(() => undefined)
      engine = null
      loadedModelId = null
      loadedMadeFrom = null
    }

    engine = await CreateMLCEngine(modelId, {
      appConfig: modelsWith(build ? [build] : []),
      initProgressCallback: (report: InitProgressReport) => {
        // WebLLM restarts its 0..1 fraction for each stage of the load, so the
        // sentence is parsed into a named stage rather than driving one bar.
        post({ type: 'progress', progress: parseLoadProgress(report.text, report.progress) })
      },
    })
    loadedModelId = modelId
    loadedMadeFrom = build?.madeFrom ?? null
    post({ type: 'ready' })
  } catch (error) {
    engine = null
    loadedModelId = null
    loadedMadeFrom = null
    post({ type: 'error', message: messageOf(error) })
  } finally {
    loading = false
  }
}

/**
 * Drops the oldest turns when the conversation outgrows the context window.
 *
 * Failing, or silently forgetting, are both worse than saying so — the caller
 * gets a `trimmed` event to render a visible notice. The estimate is
 * deliberately crude (roughly four characters per token) and deliberately
 * conservative: it reserves room for the reply.
 */
const CHARS_PER_TOKEN = 4

function trimToContext(
  messages: ChatMessage[],
  contextWindow: number,
  reserveForReply = 512,
): { kept: ChatMessage[]; dropped: number } {
  const budgetChars = Math.max(0, contextWindow - reserveForReply) * CHARS_PER_TOKEN
  const system = messages.filter((m) => m.role === 'system')
  const rest = messages.filter((m) => m.role !== 'system')

  let used = system.reduce((n, m) => n + m.content.length, 0)
  const kept: ChatMessage[] = []
  // Walk backwards so the most recent turns survive.
  for (let i = rest.length - 1; i >= 0; i -= 1) {
    const message = rest[i]!
    if (used + message.content.length > budgetChars && kept.length > 0) break
    used += message.content.length
    kept.unshift(message)
  }
  return { kept: [...system, ...kept], dropped: rest.length - kept.length }
}

async function generate(
  messages: ChatMessage[],
  contextWindow: number,
  maxTokens?: number,
): Promise<void> {
  if (!engine) {
    post({ type: 'error', message: 'No model is loaded yet.' })
    return
  }

  const { kept, dropped } = trimToContext(messages, contextWindow)
  if (dropped > 0) post({ type: 'trimmed', dropped })

  abort = new AbortController()
  const signal = abort.signal
  // The engine this reply started on: `unload` can clear the module's own
  // reference while the loop below is still reading.
  const running = engine
  // Qwen3 writes out its reasoning first unless it is asked not to (see
  // `asksNotToThink`). It is asked not to, and what WebLLM puts at the front
  // of the reply to make it so is taken off again before anything is shown.
  // That is done for every model: one that reasons without being asked (the
  // catalogue has some) opens its reply the same way, and one that does not
  // has nothing there to take off.
  const straightAway = loadedModelId !== null && asksNotToThink(loadedModelId, loadedMadeFrom ?? undefined)
  const reply = withoutThinking()

  try {
    const stream = await running.chat.completions.create({
      messages: kept as never,
      stream: true,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(straightAway ? { extra_body: { enable_thinking: false } } : {}),
    })

    for await (const chunk of stream) {
      if (signal.aborted) {
        // Stop does not leave this loop. It reads the rest and throws it away.
        //
        // WebLLM holds a lock from `create()` until its stream reaches its own
        // end, and frees it nowhere else. Leaving early ends the stream where
        // it stands, the lock stays taken, and the next message waits on it
        // for ever: Stop, then send, and nothing answered until a reload.
        // Asked to interrupt, WebLLM ends the stream within a token, so the
        // rest is short.
        //
        // The request is repeated on every chunk because WebLLM forgets one
        // that arrives before the reply has started (it clears the flag as a
        // reply starts), and a Stop it never heard would run the reply to its
        // full length with nothing on screen.
        void running.interruptGenerate()
        continue
      }
      const piece = chunk.choices[0]?.delta?.content
      const text = piece ? reply.push(piece) : ''
      if (text) post({ type: 'token', text })
    }

    // Whatever was held back while it was not yet clear how the reply began.
    // Not after a Stop: nothing more is shown once it has been pressed.
    const held = signal.aborted ? '' : reply.end()
    if (held) post({ type: 'token', text: held })

    post({ type: 'done' })
  } catch (error) {
    const message = messageOf(error)
    // A lost device or an out-of-memory kill leaves the engine unusable, and
    // pretending otherwise means every later message fails the same way. Drop it
    // so the next attempt is a genuine reload rather than a replay of the crash.
    if (isFatal(describeEngineError(message).kind)) {
      engine = null
      loadedModelId = null
      loadedMadeFrom = null
    }
    post({ type: 'error', message })
  } finally {
    abort = null
  }
}

self.onmessage = (event: MessageEvent<WorkerCommand>) => {
  const command = event.data
  switch (command.type) {
    case 'probe':
      void probe(command.modelIds, command.builds)
      break
    case 'load':
      void load(command.modelId, command.build)
      break
    case 'generate':
      void generate(command.messages, command.contextWindow, command.maxTokens)
      break
    case 'stop':
      abort?.abort()
      void engine?.interruptGenerate()
      break
    case 'unload':
      void engine?.unload()
      engine = null
      loadedModelId = null
      loadedMadeFrom = null
      break
  }
}

export {}
