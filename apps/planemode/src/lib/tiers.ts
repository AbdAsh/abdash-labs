/**
 * Pinned model builds.
 *
 * Resolved against `prebuiltAppConfig.model_list` from **@mlc-ai/web-llm 0.2.84**
 * (the exact version pinned in package.json, without a caret — `model_lib` URLs
 * embed the package version as `v0_2_84/base/…`, so a minor bump would change
 * the wasm URLs and invalidate every already-downloaded copy).
 *
 * Both tiers are `q4f32_1` rather than `q4f16_1`. The f16 builds are smaller
 * and faster but require the WebGPU `shader-f16` feature, and an app whose
 * whole promise is "it just works after one download" should not gate itself on
 * an optional GPU feature. The f16 builds remain a future opt-in.
 *
 * Weights stream from the HuggingFace CDN into WebLLM's own cache. They are
 * never self-hosted: Cloudflare Pages caps files at 25 MiB, and serving 1.8 GB
 * of weights fifty times would be 90 GB of transfer for no benefit.
 *
 * The abliterated models are not in WebLLM's list. Each is the weights of a
 * model WebLLM does list, changed by someone else and published by a third
 * party, so each says where its weights are (`build.weights`) and which of
 * WebLLM's models they were made from (`build.madeFrom`): the compiled library
 * for that model runs them, and lib/builds.ts puts the two together. They are
 * Qwen3 because that is the family there are 32-bit builds of.
 */

export type TierId = 'small' | 'mid' | 'small-abliterated' | 'mid-abliterated'

/** A build that WebLLM does not list. */
export interface OwnBuild {
  /**
   * The folder the weights are in, at one commit of their repository. `main`
   * would be whatever the repository's owner last pushed; a commit is the
   * files that were checked, for as long as the repository exists.
   */
  weights: string
  /** The model in WebLLM's list that these weights are a changed copy of. */
  madeFrom: string
}

export interface ModelTier {
  /**
   * What the app knows it by and remembers it under: one of the four it puts
   * forward (`TierId`), or the WebLLM id of a model from the catalogue.
   */
  id: string
  modelId: string
  label: string
  /** Bytes actually downloaded, measured from the HuggingFace repo file sizes. */
  approxBytes: number
  /** WebLLM's own `vram_required_MB` for this build. */
  vramRequiredMB: number
  contextWindow: number
  /** The HuggingFace repo the weights stream from. */
  weightsUrl: string
  blurb: string
  /** Set for a build that WebLLM does not list. */
  build?: OwnBuild
  /**
   * What the GPU has to offer for this build to run at all. The four put
   * forward need nothing; a 16-bit build from the catalogue needs 16-bit
   * floats, which many phones do not have.
   */
  needs?: 'shader-f16'
  /**
   * The refusals have been taken out of the weights ("abliteration": the
   * direction in the model's activations that carries a refusal is found and
   * projected away). The model answers what it was trained to decline.
   */
  abliterated?: true
  /**
   * The model writes out its reasoning before it answers unless it is asked
   * not to, and it is asked not to: a small model in a chat box is slower for
   * it and the reasoning would be shown as part of the reply.
   */
  thinksAloud?: true
}

/** The commit of `truthcoder/TC-Mini` the abliterated weights are read at. */
const TC_MINI = 'https://huggingface.co/truthcoder/TC-Mini/resolve/edeedc5ec7ed16dd57a062af77cf433981392463'

export const TIERS: ModelTier[] = [
  {
    id: 'small',
    modelId: 'Llama-3.2-1B-Instruct-q4f32_1-MLC',
    label: 'Small — Llama 3.2 1B Instruct (q4f32)',
    approxBytes: 704_588_843,
    vramRequiredMB: 1128.82,
    contextWindow: 4096,
    weightsUrl: 'https://huggingface.co/mlc-ai/Llama-3.2-1B-Instruct-q4f32_1-MLC',
    blurb: 'The safe default. Downloads fastest, runs on modest laptops and phones.',
  },
  {
    id: 'mid',
    modelId: 'Llama-3.2-3B-Instruct-q4f32_1-MLC',
    label: 'Mid — Llama 3.2 3B Instruct (q4f32)',
    approxBytes: 1_816_930_956,
    vramRequiredMB: 2951.51,
    contextWindow: 4096,
    weightsUrl: 'https://huggingface.co/mlc-ai/Llama-3.2-3B-Instruct-q4f32_1-MLC',
    blurb: 'Noticeably better answers. Wants 8 GB of memory and a capable GPU.',
  },
  {
    id: 'small-abliterated',
    modelId: 'Qwen3-0.6B-abliterated-q4f32_1-MLC',
    label: 'Small, abliterated — Qwen3 0.6B (q4f32)',
    approxBytes: 346_926_407,
    vramRequiredMB: 1924.98,
    contextWindow: 4096,
    weightsUrl: 'https://huggingface.co/truthcoder/TC-Mini',
    blurb:
      'Qwen3 0.6B with its refusals removed by mlabonne, packed for the browser by TC-Mini. ' +
      'The smallest download here. Quick, and easily wrong.',
    build: {
      weights: `${TC_MINI}/release/r1-2026-09-20-mobile/qwen3-0.6B-abl-q4f32_1/`,
      madeFrom: 'Qwen3-0.6B-q4f32_1-MLC',
    },
    abliterated: true,
    thinksAloud: true,
  },
  {
    id: 'mid-abliterated',
    modelId: 'Qwen3-1.7B-abliterated-q4f32_1-MLC',
    label: 'Mid, abliterated — Qwen3 1.7B (q4f32)',
    approxBytes: 979_560_599,
    vramRequiredMB: 2635.44,
    contextWindow: 4096,
    weightsUrl: 'https://huggingface.co/truthcoder/TC-Mini',
    blurb:
      'Qwen3 1.7B with its refusals removed by mlabonne, packed for the browser by TC-Mini. ' +
      'The better of the two at holding a conversation.',
    build: {
      weights: `${TC_MINI}/release/r1-2026-09-20-mid/qwen3-1.7B-abl-q4f32_1/`,
      madeFrom: 'Qwen3-1.7B-q4f32_1-MLC',
    },
    abliterated: true,
    thinksAloud: true,
  },
]

export const DEFAULT_TIER_ID: TierId = 'small'

export function tierById(id: TierId): ModelTier {
  const tier = TIERS.find((t) => t.id === id)
  if (!tier) throw new Error(`Unknown model tier: ${id}`)
  return tier
}

/** Human-readable download size, for stating the deal before it is accepted. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`
  return `${Math.round(bytes / 1000)} kB`
}

/**
 * Which tier this browser last committed to.
 *
 * Written the moment a download starts, not when it finishes, so a tab closed
 * at 60% still leaves a trace. On the next visit that trace is the difference
 * between "Download 1.82 GB and start" — a lie, most of it is already on disk —
 * and "you started this before; it picks up where it stopped".
 *
 * localStorage throws outright in some privacy modes, so every access is
 * wrapped. Forgetting the tier is never fatal; it just costs a landing page.
 */
export const TIER_MEMORY_KEY = 'planemode.tier'

interface StorageLike {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

function store(): StorageLike | undefined {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage ?? undefined
  } catch {
    return undefined
  }
}

/** What is written there, whatever it is. `rememberedModel` in models.ts says whether this build still knows it. */
export function readTierMemory(): string | null {
  try {
    return store()?.getItem(TIER_MEMORY_KEY) ?? null
  } catch {
    return null
  }
}

export function rememberedTier(): TierId | null {
  const raw = readTierMemory()
  // Validated against TIERS rather than cast: a stale id from an older build
  // would otherwise be handed to tierById, which throws.
  return TIERS.some((tier) => tier.id === raw) ? (raw as TierId) : null
}

export function rememberTier(id: string): void {
  try {
    store()?.setItem(TIER_MEMORY_KEY, id)
  } catch {
    // A full or disabled localStorage costs a landing page, nothing more.
  }
}

export function forgetTier(): void {
  try {
    store()?.removeItem(TIER_MEMORY_KEY)
  } catch {
    // As above.
  }
}
