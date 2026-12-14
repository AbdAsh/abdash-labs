import { CATALOGUE, asTier, type CatalogueModel } from './catalogue'
import { customModels } from './custom'
import { TIERS, readTierMemory, type ModelTier } from './tiers'

/**
 * Every model the app can load, under one roof: the four it puts forward
 * (tiers.ts), every other language model WebLLM lists (catalogue.ts), and any
 * the visitor has looked up by its address on Hugging Face (custom.ts).
 *
 * A model is known everywhere by one id. For one of the four it is the tier's
 * id, as it always was, so that a browser which chose "small" last year still
 * finds it. For one of WebLLM's it is the id WebLLM loads it by, and for one
 * from an address it is the address and the commit it was looked up at.
 */

/** The catalogue without the models the app already puts forward: those are shown once, above the rest. */
export const OTHER_MODELS: readonly CatalogueModel[] = CATALOGUE.filter(
  (model) => !TIERS.some((tier) => tier.modelId === model.id),
)

/** Any model, by its id. Null for an id this build does not know. */
export function modelById(id: string | null | undefined): ModelTier | null {
  if (!id) return null
  // One of the four by its own id, or by the WebLLM id of the same weights:
  // the same download must never be two options.
  const tier = TIERS.find((t) => t.id === id) ?? TIERS.find((t) => t.modelId === id)
  if (tier) return tier
  const listed = CATALOGUE.find((model) => model.id === id)
  if (listed) return asTier(listed)
  return customModels().find((model) => model.id === id) ?? null
}

/**
 * The model this browser last committed to, if this build still has it. See
 * `rememberTier` for when that is written and why.
 */
export function rememberedModel(): string | null {
  return modelById(readTierMemory())?.id ?? null
}

/**
 * Whether a model is asked not to reason aloud before it answers.
 *
 * Qwen3 does that, between `<think>` and `</think>`, unless it is asked not
 * to, and WebLLM asks by writing the pair, empty, into the start of the reply.
 * So only a model that reasons that way may be asked: any other would be
 * handed tags it has never seen as the first words of its own answer.
 *
 * `madeFrom` is the WebLLM model a build from somewhere else was made from,
 * which is what says how it reasons.
 */
export function asksNotToThink(modelId: string, madeFrom?: string): boolean {
  const tier = TIERS.find((t) => t.modelId === modelId)
  if (tier) return tier.thinksAloud === true
  return CATALOGUE.find((model) => model.id === (madeFrom ?? modelId))?.kind === 'qwen3'
}
