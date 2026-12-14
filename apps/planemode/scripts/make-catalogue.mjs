// Writes src/lib/catalogue.json: every language model in the list of the WebLLM that is installed,
// with what a visitor needs to know before choosing one and what this app needs to load it.
//
//   node scripts/make-catalogue.mjs
//
// Run it again after changing the WebLLM version. src/lib/catalogue.test.ts fails until it has been.
//
// WebLLM's list says what a model is called, where its weights are and how much GPU memory it wants.
// It does not say how large the download is, which is the one number this app promises to state before
// anything is fetched. So the sizes are read once, here, from each repository's file listing on
// Hugging Face, and kept in the catalogue: the app itself asks nobody anything to show the list.
//
// `fits` is a fingerprint of a model's tensors: their names, types and shapes, which are what a compiled
// model library is compiled for. Weights from somewhere else with the same fingerprint run on the same
// library, which is how a model from an address the visitor gives is matched to one.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { prebuiltAppConfig } from '@mlc-ai/web-llm'

const require = createRequire(import.meta.url)
const webllm = JSON.parse(readFileSync(require.resolve('@mlc-ai/web-llm/package.json'), 'utf8')).version
const out = fileURLToPath(new URL('../src/lib/catalogue.json', import.meta.url))

/** A tensor list as one string that is the same for the same tensors in any order. */
export function fingerprint(tensorCache) {
  const tensors = tensorCache.records.flatMap((shard) => shard.records.map((t) => `${t.name}|${t.dtype}|${t.shape.join('x')}`))
  return createHash('sha256').update(tensors.sort().join('\n')).digest('hex').slice(0, 16)
}

async function get(url, as = 'json', tries = 4) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, { headers: { 'user-agent': 'catalogue-builder' } })
    if (response.ok) return as === 'json' ? response.json() : response.text()
    if (attempt >= tries || (response.status < 500 && response.status !== 429)) throw new Error(`${response.status} for ${url}`)
    await new Promise((resolve) => setTimeout(resolve, 1500 * attempt))
  }
}

// Language models only: an embedding model answers nothing, and a vision model wants a picture.
const llm = prebuiltAppConfig.model_list.filter((record) => record.model_type === undefined || record.model_type === 0)
// A repository is listed once for each context size it is offered at. The largest is the model as published.
const byRepo = new Map()
for (const record of llm) {
  const kept = byRepo.get(record.model)
  const context = record.overrides?.context_window_size ?? 0
  if (!kept || context > (kept.overrides?.context_window_size ?? 0)) byRepo.set(record.model, record)
}
const records = [...byRepo.values()]

async function describe(record) {
  const repo = new URL(record.model).pathname.replace(/^\/|\/$/g, '')
  const [tree, config, cache] = await Promise.all([
    get(`https://huggingface.co/api/models/${repo}/tree/main`),
    get(`https://huggingface.co/${repo}/resolve/main/mlc-chat-config.json`),
    get(`https://huggingface.co/${repo}/resolve/main/tensor-cache.json`),
  ])
  const size = new Map(tree.filter((f) => f.type === 'file').map((f) => [f.path, f.size]))
  const tokenizer = config.tokenizer_files.includes('tokenizer.json') ? 'tokenizer.json' : 'tokenizer.model'
  // What WebLLM fetches, and nothing else in the repository.
  const fetched = ['mlc-chat-config.json', 'tensor-cache.json', tokenizer, ...cache.records.map((shard) => shard.dataPath)]
  const missing = fetched.filter((file) => !size.has(file))
  if (missing.length) throw new Error(`${repo} lists files it does not have: ${missing.slice(0, 3).join(', ')}`)
  return {
    id: record.model_id,
    repo,
    bytes: fetched.reduce((sum, file) => sum + size.get(file), 0),
    vramMB: record.vram_required_MB,
    contextWindow: record.overrides?.context_window_size ?? config.context_window_size,
    kind: config.model_type,
    quantization: config.quantization,
    fits: fingerprint(cache),
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const models = []
  const failed = []
  const queue = [...records]
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let record = queue.shift(); record; record = queue.shift()) {
        try {
          models.push(await describe(record))
        } catch (error) {
          failed.push(`${record.model_id}: ${error.message}`)
        }
        if ((models.length + failed.length) % 20 === 0) console.log(`${models.length + failed.length} of ${records.length}`)
      }
    }),
  )
  models.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
  writeFileSync(out, JSON.stringify({ webllm, models }, null, 1) + '\n')
  console.log(`${models.length} models written to ${out} for WebLLM ${webllm}`)
  if (failed.length) {
    console.log(`${failed.length} left out:\n  ${failed.join('\n  ')}`)
    process.exitCode = 1
  }
}
