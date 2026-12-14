import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CatalogueModel } from './catalogue'
import { customModels, forgetCustom, lookUp, parseAddress, rememberCustom, CUSTOM_MEMORY_KEY } from './custom'
import { fingerprint, type TensorCache } from './fingerprint'

afterEach(() => vi.unstubAllGlobals())

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const TENSORS: TensorCache = {
  records: [
    { dataPath: 'params_shard_0.bin', records: [{ name: 'embed.q_weight', dtype: 'uint32', shape: [1000, 64] }] },
    { dataPath: 'params_shard_1.bin', records: [{ name: 'layers.0.w', dtype: 'uint32', shape: [64, 64] }] },
  ],
}

/** A catalogue of two, one of which is what the model at the address is made from. */
async function catalogue(): Promise<CatalogueModel[]> {
  return [
    { id: 'Base-1B-q4f16_1-MLC', repo: 'mlc-ai/Base-1B-q4f16_1-MLC', bytes: 5e8, vramMB: 1500, contextWindow: 4096, kind: 'qwen3', quantization: 'q4f16_1', fits: await fingerprint(TENSORS) },
    { id: 'Other-3B-q4f32_1-MLC', repo: 'mlc-ai/Other-3B-q4f32_1-MLC', bytes: 2e9, vramMB: 3000, contextWindow: 4096, kind: 'llama', quantization: 'q4f32_1', fits: '0000000000000000' },
  ]
}

/** Hugging Face, as far as one repository goes: what each address answers. */
function huggingFace(repo = 'someone/Thing-abliterated-MLC', folder = '', changes: Record<string, unknown> = {}) {
  const at = folder ? `${folder}/` : ''
  const files = [
    { type: 'file', path: `${at}mlc-chat-config.json`, size: 2_000 },
    { type: 'file', path: `${at}tensor-cache.json`, size: 40_000 },
    { type: 'file', path: `${at}tokenizer.json`, size: 7_000_000 },
    { type: 'file', path: `${at}params_shard_0.bin`, size: 300_000_000 },
    { type: 'file', path: `${at}params_shard_1.bin`, size: 200_000_000 },
    { type: 'file', path: `${at}README.md`, size: 900 },
  ]
  const answers: Record<string, unknown> = {
    [`https://huggingface.co/api/models/${repo}/revision/main`]: { sha: SHA, gated: false, private: false },
    [`https://huggingface.co/api/models/${repo}/tree/${SHA}${folder ? '/' + folder : ''}`]: files,
    [`https://huggingface.co/${repo}/resolve/${SHA}/${at}mlc-chat-config.json`]: { model_type: 'qwen3', quantization: 'q4f16_1', tokenizer_files: ['tokenizer.json', 'vocab.json'] },
    [`https://huggingface.co/${repo}/resolve/${SHA}/${at}tensor-cache.json`]: TENSORS,
    ...changes,
  }
  const asked: string[] = []
  const fetcher = (async (url: string) => {
    asked.push(url)
    const answer = answers[url]
    if (answer === 'down') throw new TypeError('Failed to fetch')
    if (typeof answer === 'number') return new Response('', { status: answer })
    if (answer === undefined) return new Response('Not Found', { status: 404 })
    return new Response(JSON.stringify(answer), { status: 200 })
  }) as typeof fetch
  return { fetcher, asked }
}

describe('an address on Hugging Face', () => {
  it('is an owner and a name, written any of the ways people copy it', () => {
    const plain = { repo: 'someone/Thing-MLC', revision: 'main', folder: '' }
    expect(parseAddress('someone/Thing-MLC')).toEqual(plain)
    expect(parseAddress('  https://huggingface.co/someone/Thing-MLC/  ')).toEqual(plain)
    expect(parseAddress('huggingface.co/someone/Thing-MLC')).toEqual(plain)
    expect(parseAddress('https://hf.co/someone/Thing-MLC')).toEqual(plain)
    expect(parseAddress('https://huggingface.co/someone/Thing-MLC/tree/main')).toEqual(plain)
  })

  it('may name a version of the repository and a folder in it', () => {
    expect(parseAddress('https://huggingface.co/truthcoder/TC-Mini/tree/main/release/r1/qwen3-0.6B')).toEqual({
      repo: 'truthcoder/TC-Mini',
      revision: 'main',
      folder: 'release/r1/qwen3-0.6B',
    })
    expect(parseAddress(`https://huggingface.co/a/b/resolve/${SHA}/sub/`)).toEqual({ repo: 'a/b', revision: SHA, folder: 'sub' })
  })

  it('is nothing else: not another site, not a file, not a path that climbs', () => {
    for (const text of [
      '',
      'Thing-MLC',
      'https://example.com/someone/Thing-MLC',
      'https://huggingface.co.evil.example/someone/Thing-MLC',
      'https://huggingface.co/someone',
      'https://huggingface.co/datasets/someone/thing',
      'https://huggingface.co/someone/Thing-MLC/tree/main/../../other',
      'someone/Thing MLC',
      'javascript:alert(1)',
    ]) {
      expect(parseAddress(text), text).toBeNull()
    }
  })
})

describe('looking a model up by its address', () => {
  it('finds what WebLLM model it is made from, how large it is, and the commit it is at', async () => {
    const hf = huggingFace()
    const found = await lookUp('someone/Thing-abliterated-MLC', { fetcher: hf.fetcher, catalogue: await catalogue() })

    expect(found.ok).toBe(true)
    if (!found.ok) return
    expect(found.model.build).toEqual({
      weights: `https://huggingface.co/someone/Thing-abliterated-MLC/resolve/${SHA}/`,
      madeFrom: 'Base-1B-q4f16_1-MLC',
    })
    // The configuration, the index, the one tokenizer file WebLLM reads, and the weights. Not the README.
    expect(found.model.approxBytes).toBe(2_000 + 40_000 + 7_000_000 + 300_000_000 + 200_000_000)
    expect(found.model.label).toBe('someone/Thing-abliterated-MLC (q4f16)')
    expect(found.model.vramRequiredMB).toBe(1500)
    expect(found.model.contextWindow).toBe(4096)
    expect(found.model.needs).toBe('shader-f16')
    expect(found.model.id).toBe(found.model.modelId)
    expect(found.model.id).toContain(SHA)
  })

  it('looks in the folder the address names, and says so in the name', async () => {
    const hf = huggingFace('truthcoder/TC-Mini', 'release/r1/qwen3-0.6B')
    const found = await lookUp('https://huggingface.co/truthcoder/TC-Mini/tree/main/release/r1/qwen3-0.6B', {
      fetcher: hf.fetcher,
      catalogue: await catalogue(),
    })
    expect(found.ok).toBe(true)
    if (!found.ok) return
    expect(found.model.build?.weights).toBe(`https://huggingface.co/truthcoder/TC-Mini/resolve/${SHA}/release/r1/qwen3-0.6B/`)
    expect(found.model.label).toBe('truthcoder/TC-Mini, qwen3-0.6B (q4f16)')
  })

  it('asks only Hugging Face, and only about that model', async () => {
    const hf = huggingFace()
    await lookUp('someone/Thing-abliterated-MLC', { fetcher: hf.fetcher, catalogue: await catalogue() })
    expect(hf.asked.length).toBeGreaterThan(0)
    for (const url of hf.asked) expect(url).toMatch(/^https:\/\/huggingface\.co\/(api\/models\/)?someone\/Thing-abliterated-MLC\//)
  })

  const refusal = async (text: string, changes: Record<string, unknown> = {}, repo = 'someone/Thing-abliterated-MLC') => {
    const found = await lookUp(text, { fetcher: huggingFace(repo, '', changes).fetcher, catalogue: await catalogue() })
    expect(found.ok).toBe(false)
    return found.ok ? '' : found.why
  }
  const REPO = 'someone/Thing-abliterated-MLC'

  it('says so when that is not an address', async () => {
    expect(await refusal('not an address at all')).toMatch(/not the address of a model on Hugging Face/)
  })

  it('says so when there is no such model, or it is not public', async () => {
    expect(await refusal('someone/Nothing-Here')).toMatch(/no model at that address/)
    expect(await refusal(REPO, { [`https://huggingface.co/api/models/${REPO}/revision/main`]: 401 })).toMatch(/no model at that address/)
  })

  it('says so when the model is gated', async () => {
    const why = await refusal(REPO, { [`https://huggingface.co/api/models/${REPO}/revision/main`]: { sha: SHA, gated: 'auto' } })
    expect(why).toMatch(/gated/)
  })

  it('says so when it is not a model packed for WebLLM', async () => {
    const why = await refusal(REPO, { [`https://huggingface.co/${REPO}/resolve/${SHA}/mlc-chat-config.json`]: 404 })
    expect(why).toMatch(/not packed for WebLLM/)
  })

  it('says so when it was packed for an older WebLLM', async () => {
    const why = await refusal(REPO, {
      [`https://huggingface.co/${REPO}/resolve/${SHA}/tensor-cache.json`]: 404,
      [`https://huggingface.co/api/models/${REPO}/tree/${SHA}`]: [
        { type: 'file', path: 'mlc-chat-config.json', size: 2000 },
        { type: 'file', path: 'ndarray-cache.json', size: 40000 },
      ],
    })
    expect(why).toMatch(/older WebLLM/)
  })

  it('says so when WebLLM has no library that fits it', async () => {
    const other: TensorCache = { records: [{ dataPath: 'params_shard_0.bin', records: [{ name: 'something.else', dtype: 'float32', shape: [3] }] }] }
    const why = await refusal(REPO, { [`https://huggingface.co/${REPO}/resolve/${SHA}/tensor-cache.json`]: other })
    expect(why).toMatch(/no compiled library/)
  })

  it('says so when the repository does not have every file its index lists', async () => {
    const why = await refusal(REPO, {
      [`https://huggingface.co/api/models/${REPO}/tree/${SHA}`]: [
        { type: 'file', path: 'mlc-chat-config.json', size: 2000 },
        { type: 'file', path: 'tensor-cache.json', size: 40000 },
        { type: 'file', path: 'tokenizer.json', size: 7_000_000 },
        { type: 'file', path: 'params_shard_0.bin', size: 300_000_000 },
      ],
    })
    expect(why).toMatch(/does not have every file/)
  })

  it('says so when Hugging Face cannot be reached, and when it answers with trouble', async () => {
    expect(await refusal(REPO, { [`https://huggingface.co/api/models/${REPO}/revision/main`]: 'down' })).toMatch(/could not be reached/)
    expect(await refusal(REPO, { [`https://huggingface.co/api/models/${REPO}/revision/main`]: 503 })).toMatch(/could not be reached|would not answer/)
  })
})

describe('the models a visitor has looked up', () => {
  function memory(start: Record<string, string> = {}) {
    const held = new Map(Object.entries(start))
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => held.get(key) ?? null,
      setItem: (key: string, value: string) => void held.set(key, value),
      removeItem: (key: string) => void held.delete(key),
    })
    return held
  }
  const found = async (repo = 'someone/Thing-abliterated-MLC') => {
    const result = await lookUp(repo, { fetcher: huggingFace(repo).fetcher, catalogue: await catalogue() })
    if (!result.ok) throw new Error(result.why)
    return result.model
  }

  it('are remembered, so that a return visit knows the one that was chosen', async () => {
    memory()
    const model = await found()
    rememberCustom(model)
    expect(customModels(await catalogue())).toEqual([model])
  })

  it('are a few at most, the latest first, each once', async () => {
    memory()
    const names = ['a/one-MLC', 'a/two-MLC', 'a/three-MLC', 'a/four-MLC', 'a/five-MLC']
    for (const name of names) rememberCustom(await found(name))
    rememberCustom(await found('a/three-MLC'))
    const kept = customModels(await catalogue()).map((m) => m.label)
    expect(kept[0]).toBe('a/three-MLC (q4f16)')
    expect(new Set(kept).size).toBe(kept.length)
    expect(kept.length).toBeLessThanOrEqual(4)
  })

  it('can be forgotten', async () => {
    memory()
    const model = await found()
    rememberCustom(model)
    forgetCustom(model.id)
    expect(customModels(await catalogue())).toEqual([])
  })

  // What is in localStorage is what a script on this origin wrote there, which
  // is this app unless something has gone wrong. It is read as a claim, and
  // only weights on Hugging Face made from a model WebLLM has are believed.
  it('are not believed when what is remembered is not what this app writes', async () => {
    const list = await catalogue()
    const good = { repo: 'a/b-MLC', sha: SHA, folder: '', bytes: 5, madeFrom: 'Base-1B-q4f16_1-MLC' }
    for (const bad of [
      'not json',
      JSON.stringify({ repo: 'a/b' }),
      JSON.stringify([{ ...good, repo: 'https://evil.example/a/b' }]),
      JSON.stringify([{ ...good, sha: '../../etc' }]),
      JSON.stringify([{ ...good, folder: '../up' }]),
      JSON.stringify([{ ...good, madeFrom: 'No-Such-Model-MLC' }]),
      JSON.stringify([{ ...good, bytes: 'many' }]),
    ]) {
      memory({ [CUSTOM_MEMORY_KEY]: bad })
      expect(customModels(list), bad).toEqual([])
    }
    memory({ [CUSTOM_MEMORY_KEY]: JSON.stringify([good]) })
    expect(customModels(list)).toHaveLength(1)
  })

  it('are none where nothing can be remembered', async () => {
    vi.stubGlobal('localStorage', undefined)
    expect(customModels(await catalogue())).toEqual([])
    expect(() => rememberCustom({ id: 'x' } as never)).not.toThrow()
  })
})
