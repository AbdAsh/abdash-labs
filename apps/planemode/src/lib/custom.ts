import { CATALOGUE, nameOf, needsF16, type CatalogueModel } from './catalogue'
import { fingerprint, type TensorCache } from './fingerprint'
import type { ModelTier } from './tiers'

/**
 * A model of the visitor's own choosing, from its address on Hugging Face.
 *
 * WebLLM runs a model that is packed its way (the format is called MLC) and
 * that it has a compiled library for. It has a library for each model in its
 * own list, and such a library runs any weights put together exactly like that
 * model's: a fine-tune of it, an abliteration of it. So an address is looked
 * up, the model's tensors are fingerprinted (fingerprint.ts), and if one of
 * WebLLM's models has the same fingerprint, the weights at the address run on
 * that model's library. If none has, nothing here can run them, and the
 * visitor is told so before a byte of the weights is fetched.
 *
 * Looking a model up asks Hugging Face four small questions about it, from
 * the visitor's browser and only when they press the button. What comes back
 * is pinned to the commit the repository was at, so that what was looked up is
 * what is downloaded, now and on every later visit.
 */

export interface Address {
  /** `owner/name`. */
  repo: string
  /** A branch, a tag or a commit. `main` unless the address says. */
  revision: string
  /** The folder of the repository the model is in, when it is not at the top. No slashes at the ends. */
  folder: string
}

export type Found = { ok: true; model: ModelTier } | { ok: false; why: string }

/** A model that was looked up, as it is remembered: enough to make it again, and nothing that could be made up. */
interface Remembered {
  repo: string
  /** The commit the repository was at. */
  sha: string
  folder: string
  bytes: number
  /** The WebLLM model whose library runs it. */
  madeFrom: string
}

export const CUSTOM_MEMORY_KEY = 'planemode.custom'
/** How many looked-up models are remembered. Each is a download somebody may still have on disk. */
const REMEMBERED_AT_MOST = 4

const HOSTS = new Set(['huggingface.co', 'www.huggingface.co', 'hf.co'])
/** One part of a path: letters, digits, dots, dashes and underscores, and not starting with a dot, so never `.` or `..`. */
const PART = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/
const COMMIT = /^[0-9a-f]{40}$/
/** What Hugging Face keeps under the same roof as models and is not one. */
const NOT_MODELS = new Set(['datasets', 'spaces', 'api', 'docs', 'models', 'collections', 'organizations'])

/** An address as people copy it: `owner/name`, or the page's own URL, with or without a version and a folder. */
export function parseAddress(text: string): Address | null {
  let path = text.trim()
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(path)
  if (hasScheme || /^(www\.)?(huggingface\.co|hf\.co)\//i.test(path)) {
    let url: URL
    try {
      url = new URL(hasScheme ? path : `https://${path}`)
    } catch {
      return null
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (!HOSTS.has(url.hostname.toLowerCase())) return null
    path = url.pathname
  }

  const parts = path.split('/').filter(Boolean)
  const [owner, name, view, revision = 'main', ...folder] = parts
  if (!owner || !name || NOT_MODELS.has(owner)) return null
  if (view !== undefined && view !== 'tree' && view !== 'resolve' && view !== 'blob') return null
  if (![owner, name, revision, ...folder].every((part) => PART.test(part))) return null
  return { repo: `${owner}/${name}`, revision, folder: folder.join('/') }
}

const no = (why: string): Found => ({ ok: false, why })
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function isTensorCache(value: unknown): value is TensorCache {
  return (
    isRecord(value) &&
    Array.isArray(value.records) &&
    value.records.length > 0 &&
    value.records.every(
      (file) =>
        isRecord(file) &&
        typeof file.dataPath === 'string' &&
        PART.test(file.dataPath) &&
        Array.isArray(file.records) &&
        file.records.every(
          (t) => isRecord(t) && typeof t.name === 'string' && typeof t.dtype === 'string' && Array.isArray(t.shape),
        ),
    )
  )
}

/** The model a remembered or looked-up description stands for. */
function asModel(known: Remembered, base: CatalogueModel): ModelTier {
  const id = `hf:${known.repo}@${known.sha}${known.folder ? `:${known.folder}` : ''}`
  const at = known.folder ? `/${known.folder}` : ''
  const where = known.folder ? `${known.repo}, ${known.folder.split('/').pop()}` : known.repo
  return {
    id,
    modelId: id,
    label: `${where} (${base.quantization.replace(/_\d+$/, '')})`,
    approxBytes: known.bytes,
    vramRequiredMB: base.vramMB,
    contextWindow: base.contextWindow,
    weightsUrl: `https://huggingface.co/${known.repo}/tree/${known.sha}${at}`,
    blurb:
      `From the address you gave, as it stood when you looked it up. It runs on the library WebLLM has for ` +
      `${nameOf(base.id)} and wants about ${(base.vramMB / 1024).toFixed(1)} GB of graphics memory. ` +
      `Nobody here has seen it: what it says is its makers’ doing and yours.`,
    build: { weights: `https://huggingface.co/${known.repo}/resolve/${known.sha}${at}/`, madeFrom: base.id },
    ...(needsF16(base.quantization) ? { needs: 'shader-f16' as const } : {}),
  }
}

/**
 * Looks a model up by its address. Either it can be run, and comes back ready
 * to be chosen, or it cannot, and what comes back is why, in words for the
 * person who typed the address.
 */
export async function lookUp(
  text: string,
  { fetcher = fetch, catalogue = CATALOGUE }: { fetcher?: typeof fetch; catalogue?: readonly CatalogueModel[] } = {},
): Promise<Found> {
  const address = parseAddress(text)
  if (!address) {
    return no('That is not the address of a model on Hugging Face. One looks like huggingface.co/owner/name.')
  }

  /** The answer to one question: its status (0 when there was none) and what it said, if it said JSON. */
  const ask = async (url: string): Promise<{ status: number; said?: unknown }> => {
    try {
      const response = await fetcher(url)
      if (!response.ok) return { status: response.status }
      return { status: 200, said: (await response.json()) as unknown }
    } catch {
      return { status: 0 }
    }
  }
  const unreachable = (status: number) =>
    no(
      status === 0
        ? 'Hugging Face could not be reached. Nothing was fetched and nothing has changed.'
        : `Hugging Face would not answer (it said ${status}). Nothing was fetched and nothing has changed.`,
    )

  const api = `https://huggingface.co/api/models/${address.repo}`
  const revision = await ask(`${api}/revision/${address.revision}`)
  if ([401, 403, 404].includes(revision.status)) {
    return no('Hugging Face has no model at that address, or it is not public.')
  }
  if (revision.status !== 200) return unreachable(revision.status)
  const about = revision.said
  if (!isRecord(about) || typeof about.sha !== 'string' || !COMMIT.test(about.sha)) return unreachable(200)
  if (about.gated || about.private) {
    return no('That model is gated: its files cannot be fetched without signing in, which this page never does.')
  }

  const sha = about.sha
  const at = address.folder ? `${address.folder}/` : ''
  const files = `https://huggingface.co/${address.repo}/resolve/${sha}/${at}`
  const [listing, config, cache] = await Promise.all([
    ask(`${api}/tree/${sha}${address.folder ? `/${address.folder}` : ''}`),
    ask(`${files}mlc-chat-config.json`),
    ask(`${files}tensor-cache.json`),
  ])
  const failed = [listing, config, cache].find((answer) => answer.status === 0 || answer.status >= 500)
  if (failed) return unreachable(failed.status)

  const size = new Map<string, number>()
  if (Array.isArray(listing.said)) {
    for (const file of listing.said) {
      if (isRecord(file) && file.type === 'file' && typeof file.path === 'string' && typeof file.size === 'number') {
        size.set(file.path.slice(at.length), file.size)
      }
    }
  }

  if (config.status !== 200 || !isRecord(config.said)) {
    return no(
      'That model is not packed for WebLLM: it has no mlc-chat-config.json. Models are published in several ' +
        'forms, and the one that runs here is called MLC. Its name usually ends in “-MLC”.',
    )
  }
  if (cache.status !== 200 || !isTensorCache(cache.said)) {
    return no(
      size.has('ndarray-cache.json')
        ? 'That model was packed for an older WebLLM: it has ndarray-cache.json where this one reads tensor-cache.json. A newer packing of it would run.'
        : 'That model is not complete: it has no tensor-cache.json, which is the index of its weights.',
    )
  }

  const fits = await fingerprint(cache.said)
  const base = catalogue.find((model) => model.fits === fits)
  if (!base) {
    return no(
      'WebLLM has no compiled library for a model put together like this one. It can run weights made from any ' +
        'model in the list above and packed the same way, and this is none of those.',
    )
  }

  const tokenizers = Array.isArray(config.said.tokenizer_files) ? config.said.tokenizer_files : []
  const tokenizer = tokenizers.includes('tokenizer.json') ? 'tokenizer.json' : 'tokenizer.model'
  const fetched = ['mlc-chat-config.json', 'tensor-cache.json', tokenizer, ...cache.said.records.map((file) => file.dataPath)]
  const missing = fetched.filter((file) => !size.has(file))
  if (missing.length > 0) {
    return no(
      `That repository does not have every file its own index lists (${missing.length} ` +
        `${missing.length === 1 ? 'is' : 'are'} missing), so the download would fail part of the way through.`,
    )
  }

  const bytes = fetched.reduce((sum, file) => sum + (size.get(file) ?? 0), 0)
  return { ok: true, model: asModel({ repo: address.repo, sha, folder: address.folder, bytes, madeFrom: base.id }, base) }
}

/* ── Remembering them ───────────────────────────────────────────────────── */

interface StorageLike {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

function store(): StorageLike | undefined {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage ?? undefined
  } catch {
    return undefined
  }
}

/** What is written in storage, as far as it is what this app writes there. */
function remembered(): Remembered[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(store()?.getItem(CUSTOM_MEMORY_KEY) ?? '[]')
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter(
    (item): item is Remembered =>
      isRecord(item) &&
      typeof item.repo === 'string' &&
      item.repo.split('/').length === 2 &&
      item.repo.split('/').every((part) => PART.test(part)) &&
      typeof item.sha === 'string' &&
      COMMIT.test(item.sha) &&
      typeof item.folder === 'string' &&
      (item.folder === '' || item.folder.split('/').every((part) => PART.test(part))) &&
      typeof item.bytes === 'number' &&
      Number.isFinite(item.bytes) &&
      item.bytes > 0 &&
      typeof item.madeFrom === 'string',
  )
}

function write(list: Remembered[]): void {
  try {
    store()?.setItem(CUSTOM_MEMORY_KEY, JSON.stringify(list.slice(0, REMEMBERED_AT_MOST)))
  } catch {
    // A full or disabled localStorage costs a second look-up, nothing more.
  }
}

/** A looked-up model as it is remembered, read back off the model itself. */
function describe(model: ModelTier): Remembered | null {
  const match = model.build?.weights.match(/^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/([0-9a-f]{40})\/(.*)$/)
  if (!match || !model.build) return null
  return {
    repo: match[1]!,
    sha: match[2]!,
    folder: match[3]!.replace(/\/$/, ''),
    bytes: model.approxBytes,
    madeFrom: model.build.madeFrom,
  }
}

const same = (a: Remembered, b: Remembered) => a.repo === b.repo && a.sha === b.sha && a.folder === b.folder

/**
 * The models this browser has looked up, the latest first. Only those made
 * from a model the catalogue has: what is in storage is read as a claim, and
 * the only weights it can name are on Hugging Face.
 */
export function customModels(catalogue: readonly CatalogueModel[] = CATALOGUE): ModelTier[] {
  return remembered().flatMap((known) => {
    const base = catalogue.find((model) => model.id === known.madeFrom)
    return base ? [asModel(known, base)] : []
  })
}

/** Keeps a looked-up model for the next visit, at the front of the few that are kept. */
export function rememberCustom(model: ModelTier): void {
  const known = describe(model)
  if (!known) return
  write([known, ...remembered().filter((other) => !same(other, known))])
}

export function forgetCustom(id: string): void {
  write(remembered().filter((known) => `hf:${known.repo}@${known.sha}${known.folder ? `:${known.folder}` : ''}` !== id))
}
