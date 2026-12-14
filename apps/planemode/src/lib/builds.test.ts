import { describe, expect, it } from 'vitest'
// The real list, from the WebLLM that is installed: what these tests are for is
// noticing when a new version of it no longer has what the tiers count on.
import { prebuiltAppConfig } from '@mlc-ai/web-llm'
import { withOwnBuilds } from './builds'
import { TIERS } from './tiers'

const ours = TIERS.filter((tier) => tier.build)
const theirs = TIERS.filter((tier) => !tier.build)
const record = (id: string) => withOwnBuilds(prebuiltAppConfig, TIERS).model_list.find((r) => r.model_id === id)
const stock = (id: string) => prebuiltAppConfig.model_list.find((r) => r.model_id === id)

describe('the models WebLLM is told about', () => {
  it('are all of its own, untouched, and ours after them', () => {
    const list = withOwnBuilds(prebuiltAppConfig, TIERS).model_list
    expect(list.slice(0, prebuiltAppConfig.model_list.length)).toEqual(prebuiltAppConfig.model_list)
    expect(list.slice(prebuiltAppConfig.model_list.length).map((r) => r.model_id)).toEqual(ours.map((t) => t.modelId))
  })

  it('include some of ours at all', () => {
    expect(ours.length).toBeGreaterThan(0)
  })

  it('leave the standard models to WebLLM, which still lists them', () => {
    for (const tier of theirs) expect(stock(tier.modelId), tier.modelId).toBeDefined()
  })

  it('give a build of ours its own weights and its own name', () => {
    for (const tier of ours) {
      expect(record(tier.modelId)?.model).toBe(tier.build!.weights)
      expect(stock(tier.modelId), `${tier.modelId} must not shadow a model of WebLLM's`).toBeUndefined()
    }
  })

  it('run a build of ours on the library WebLLM ships for the model it was made from, within the same limits', () => {
    for (const tier of ours) {
      const base = stock(tier.build!.madeFrom)
      expect(base, `WebLLM has no ${tier.build!.madeFrom}`).toBeDefined()
      const mine = record(tier.modelId)!
      expect(mine.model_lib).toBe(base!.model_lib)
      expect(mine.overrides).toEqual(base!.overrides)
      expect(mine.vram_required_MB).toBe(base!.vram_required_MB)
      // The figure the picker shows is the one WebLLM gives, not a guess.
      expect(tier.vramRequiredMB).toBe(base!.vram_required_MB)
      expect(tier.contextWindow).toBe(base!.overrides?.context_window_size)
    }
  })

  it('leave out a build whose model WebLLM no longer has, and keep the rest', () => {
    const without = { ...prebuiltAppConfig, model_list: prebuiltAppConfig.model_list.filter((r) => r.model_id !== ours[0]!.build!.madeFrom) }
    const ids = withOwnBuilds(without, TIERS).model_list.map((r) => r.model_id)
    expect(ids).not.toContain(ours[0]!.modelId)
    for (const tier of ours.slice(1)) expect(ids).toContain(tier.modelId)
  })

  it('do not change the list they were made from', () => {
    const before = prebuiltAppConfig.model_list.length
    withOwnBuilds(prebuiltAppConfig, TIERS)
    expect(prebuiltAppConfig.model_list).toHaveLength(before)
  })
})
