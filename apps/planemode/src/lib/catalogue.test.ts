import { describe, expect, it } from 'vitest'
// The real list, from the WebLLM that is installed. See builds.test.ts.
import { prebuiltAppConfig } from '@mlc-ai/web-llm'
import installed from '@mlc-ai/web-llm/package.json'
import { CATALOGUE, CATALOGUE_WEBLLM, asTier, findModels, nameOf } from './catalogue'
import { TIERS } from './tiers'

/** WebLLM's language models: not the ones that embed text, and not the ones that want a picture. */
const languageModels = prebuiltAppConfig.model_list.filter(
  (record) => record.model_type === undefined || record.model_type === 0,
)
const record = (id: string) => languageModels.find((r) => r.model_id === id)
const entry = (id: string) => CATALOGUE.find((model) => model.id === id)

/**
 * The catalogue is a file made by scripts/make-catalogue.mjs from WebLLM's list
 * and from each model's repository. These hold it to the WebLLM that is
 * installed, so that a new version cannot be put in without making it again.
 */
describe('the catalogue of models', () => {
  it('was made for the WebLLM that is installed', () => {
    expect(CATALOGUE_WEBLLM).toBe(installed.version)
  })

  it('has every language model WebLLM lists, once for each set of weights', () => {
    const repositories = new Set(languageModels.map((r) => r.model))
    expect(CATALOGUE).toHaveLength(repositories.size)
    expect(new Set(CATALOGUE.map((model) => `https://huggingface.co/${model.repo}`))).toEqual(repositories)
  })

  it('names each by an id WebLLM loads, at the largest context it is offered at', () => {
    for (const model of CATALOGUE) {
      const listed = record(model.id)
      expect(listed, model.id).toBeDefined()
      const largest = Math.max(
        ...languageModels.filter((r) => r.model === listed!.model).map((r) => r.overrides?.context_window_size ?? 0),
      )
      expect(model.contextWindow, model.id).toBe(largest)
      expect(model.vramMB, model.id).toBe(listed!.vram_required_MB)
    }
  })

  it('leaves out what cannot hold a conversation', () => {
    const others = prebuiltAppConfig.model_list.filter((r) => r.model_type !== undefined && r.model_type !== 0)
    expect(others.length).toBeGreaterThan(0)
    for (const other of others) expect(entry(other.model_id)).toBeUndefined()
  })

  it('knows the size of every download, and what each model is made of', () => {
    for (const model of CATALOGUE) {
      expect(model.bytes, model.id).toBeGreaterThan(50_000_000)
      expect(model.fits, model.id).toMatch(/^[0-9a-f]{16}$/)
      expect(model.id, model.id).toContain(model.quantization)
      expect(model.kind, model.id).toBeTruthy()
    }
  })

  it('has the models the four given options are, or are made from', () => {
    for (const tier of TIERS) expect(entry(tier.build?.madeFrom ?? tier.modelId), tier.id).toBeDefined()
  })
})

describe('a model’s name', () => {
  it('is its id without the build it comes in', () => {
    expect(nameOf('Qwen2.5-3B-Instruct-q4f16_1-MLC')).toBe('Qwen2.5 3B Instruct')
    expect(nameOf('Llama-3.2-1B-Instruct-q4f32_1-MLC')).toBe('Llama 3.2 1B Instruct')
    expect(nameOf('DeepSeek-R1-Distill-Qwen-7B-q4f16_1-MLC')).toBe('DeepSeek R1 Distill Qwen 7B')
    expect(nameOf('SmolLM2-360M-Instruct-q0f32-MLC')).toBe('SmolLM2 360M Instruct')
  })

  it('is the id itself when the id is not put together that way', () => {
    expect(nameOf('something-else')).toBe('something else')
  })
})

describe('a model from the catalogue, as an option', () => {
  const qwen = asTier(entry('Qwen2.5-3B-Instruct-q4f16_1-MLC')!)
  const llama = asTier(entry('Llama-3.2-3B-Instruct-q4f32_1-MLC')!)

  it('is loaded by its WebLLM id and says what it is and what it weighs', () => {
    expect(qwen.id).toBe('Qwen2.5-3B-Instruct-q4f16_1-MLC')
    expect(qwen.modelId).toBe(qwen.id)
    expect(qwen.label).toBe('Qwen2.5 3B Instruct (q4f16)')
    expect(qwen.approxBytes).toBe(entry(qwen.id)!.bytes)
    expect(qwen.weightsUrl).toBe('https://huggingface.co/mlc-ai/Qwen2.5-3B-Instruct-q4f16_1-MLC')
    expect(qwen.blurb).toMatch(/GB of graphics memory/)
  })

  it('says when it needs what not every GPU has', () => {
    expect(qwen.needs).toBe('shader-f16')
    expect(llama.needs).toBeUndefined()
  })

  it('is not a build of ours: WebLLM knows where its weights are', () => {
    expect(qwen.build).toBeUndefined()
  })
})

describe('looking for a model', () => {
  const ids = (query: string) => findModels(query).map((model) => model.id)

  it('finds by any words of the name, in any order and any case', () => {
    expect(ids('qwen 3b coder')).toEqual(expect.arrayContaining(['Qwen2.5-Coder-3B-Instruct-q4f16_1-MLC']))
    for (const id of ids('qwen 3b coder')) expect(id.toLowerCase()).toMatch(/qwen/)
    expect(ids('CODER qwen')).toEqual(ids('qwen coder'))
  })

  it('finds by the kind of build', () => {
    const found = ids('llama q4f32')
    expect(found.length).toBeGreaterThan(0)
    for (const id of found) expect(id).toMatch(/q4f32/)
  })

  it('gives everything for nothing, the smallest download first', () => {
    const all = findModels('')
    expect(all).toHaveLength(CATALOGUE.length)
    for (let i = 1; i < all.length; i += 1) expect(all[i]!.bytes).toBeGreaterThanOrEqual(all[i - 1]!.bytes)
  })

  it('gives nothing for what is not there', () => {
    expect(findModels('gpt-5')).toEqual([])
  })
})
