import { afterEach, describe, expect, it, vi } from 'vitest'
import { CATALOGUE } from './catalogue'
import { CUSTOM_MEMORY_KEY } from './custom'
import { OTHER_MODELS, asksNotToThink, modelById, rememberedModel } from './models'
import { TIERS, TIER_MEMORY_KEY, rememberTier } from './tiers'

afterEach(() => vi.unstubAllGlobals())

function memory(start: Record<string, string> = {}) {
  const held = new Map(Object.entries(start))
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  })
}

describe('a model, by the id it is remembered under', () => {
  it('is one of the four the app puts forward', () => {
    for (const tier of TIERS) expect(modelById(tier.id)).toBe(tier)
  })

  it('is any model of the catalogue, by its WebLLM id', () => {
    const qwen = modelById('Qwen2.5-3B-Instruct-q4f16_1-MLC')
    expect(qwen?.modelId).toBe('Qwen2.5-3B-Instruct-q4f16_1-MLC')
    expect(qwen?.approxBytes).toBe(CATALOGUE.find((m) => m.id === qwen!.id)!.bytes)
  })

  // Otherwise the same weights would be two options, and one would say
  // "download 705 MB" of a model that is already on the device.
  it('is the one of the four that a WebLLM id is, when it is one of them', () => {
    expect(modelById('Llama-3.2-1B-Instruct-q4f32_1-MLC')).toBe(TIERS.find((t) => t.id === 'small'))
  })

  it('is nothing for an id this build does not know, or for none', () => {
    expect(modelById('GPT-5-q4f32_1-MLC')).toBeNull()
    expect(modelById(null)).toBeNull()
    expect(modelById('')).toBeNull()
  })
})

describe('the other models', () => {
  it('are the catalogue without the ones the app already puts forward', () => {
    const shownAbove = TIERS.filter((t) => !t.build).map((t) => t.modelId)
    expect(shownAbove.length).toBeGreaterThan(0)
    for (const id of shownAbove) expect(OTHER_MODELS.map((m) => m.id)).not.toContain(id)
    expect(OTHER_MODELS).toHaveLength(CATALOGUE.length - shownAbove.length)
  })
})

describe('the model a visitor chose before', () => {
  it('is remembered whether it is one of the four or one from the catalogue', () => {
    memory()
    rememberTier('mid')
    expect(rememberedModel()).toBe('mid')
    rememberTier('Qwen2.5-3B-Instruct-q4f16_1-MLC')
    expect(rememberedModel()).toBe('Qwen2.5-3B-Instruct-q4f16_1-MLC')
  })

  it('is forgotten when this build no longer has it', () => {
    memory({ [TIER_MEMORY_KEY]: 'a-model-from-an-older-build' })
    expect(rememberedModel()).toBeNull()
  })

  it('is nothing on a first visit, or where nothing can be remembered', () => {
    memory()
    expect(rememberedModel()).toBeNull()
    vi.stubGlobal('localStorage', undefined)
    expect(rememberedModel()).toBeNull()
  })
})

/**
 * Qwen3 reasons aloud before it answers unless it is asked not to. Asking is
 * done by writing into the reply, so a model that does not reason that way
 * must not be asked: it would be handed tags it has never seen.
 */
describe('asking a model not to think aloud', () => {
  it('is done for Qwen3, ours and WebLLM’s', () => {
    expect(asksNotToThink('Qwen3-0.6B-abliterated-q4f32_1-MLC')).toBe(true)
    expect(asksNotToThink('Qwen3-4B-q4f16_1-MLC')).toBe(true)
  })

  it('is done for a model from an address that is made from Qwen3', () => {
    expect(asksNotToThink('hf:someone/thing@abc', 'Qwen3-1.7B-q4f32_1-MLC')).toBe(true)
    expect(asksNotToThink('hf:someone/thing@abc', 'Llama-3.2-1B-Instruct-q4f32_1-MLC')).toBe(false)
    expect(asksNotToThink('hf:someone/thing@abc')).toBe(false)
  })

  it('is not done for anything else', () => {
    expect(asksNotToThink('Llama-3.2-1B-Instruct-q4f32_1-MLC')).toBe(false)
    expect(asksNotToThink('Qwen2.5-3B-Instruct-q4f16_1-MLC')).toBe(false)
    expect(asksNotToThink('Qwen3.5-2B-q4f16_1-MLC')).toBe(false)
    expect(asksNotToThink('DeepSeek-R1-Distill-Qwen-7B-q4f16_1-MLC')).toBe(false)
    expect(asksNotToThink('no-such-model')).toBe(false)
  })
})

describe('a model the visitor looked up by its address', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567'
  const stored = JSON.stringify([{ repo: 'someone/Thing-MLC', sha, folder: '', bytes: 500_000_000, madeFrom: 'Qwen3-0.6B-q4f32_1-MLC' }])

  it('is a model like any other, by its id, on this visit and the next', () => {
    memory({ [CUSTOM_MEMORY_KEY]: stored, [TIER_MEMORY_KEY]: `hf:someone/Thing-MLC@${sha}` })
    const model = modelById(`hf:someone/Thing-MLC@${sha}`)
    expect(model?.build).toEqual({
      weights: `https://huggingface.co/someone/Thing-MLC/resolve/${sha}/`,
      madeFrom: 'Qwen3-0.6B-q4f32_1-MLC',
    })
    expect(rememberedModel()).toBe(`hf:someone/Thing-MLC@${sha}`)
  })

  it('is nothing once it has been forgotten', () => {
    memory({ [TIER_MEMORY_KEY]: `hf:someone/Thing-MLC@${sha}` })
    expect(modelById(`hf:someone/Thing-MLC@${sha}`)).toBeNull()
    expect(rememberedModel()).toBeNull()
  })
})
