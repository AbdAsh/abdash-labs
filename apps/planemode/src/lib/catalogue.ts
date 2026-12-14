import data from './catalogue.json'
import type { ModelTier } from './tiers'

/**
 * Every language model WebLLM can load, for the visitor who wants one that is
 * not among the four this app puts forward.
 *
 * The list is a file, made by scripts/make-catalogue.mjs and checked against
 * the installed WebLLM by catalogue.test.ts. A file and not a question to
 * WebLLM, because WebLLM is six megabytes that a visitor who has not yet
 * agreed to anything should not be sent, and because its own list does not say
 * the one thing this app promises to say first: how large the download is.
 */

export interface CatalogueModel {
  /** The name WebLLM loads it by. */
  id: string
  /** Its repository on Hugging Face, as `owner/name`. */
  repo: string
  /** What WebLLM fetches of it: the weights, their index, the tokenizer and the configuration. */
  bytes: number
  /** WebLLM's `vram_required_MB`. */
  vramMB: number
  contextWindow: number
  /** The architecture, as the model's own configuration names it: `llama`, `qwen3`, … */
  kind: string
  /** How the weights are packed: `q4f32_1`, `q4f16_1`, … */
  quantization: string
  /**
   * A fingerprint of the model's tensors. Weights with the same fingerprint
   * run on the same compiled library, whoever published them.
   */
  fits: string
}

export const CATALOGUE: readonly CatalogueModel[] = data.models
/** The WebLLM version the catalogue was made from. */
export const CATALOGUE_WEBLLM: string = data.webllm

/** `-q4f16_1-MLC` and the like: the build a model comes in, at the end of its id. */
const BUILD = /-(q\d+f\d+)(?:_\d+)?-MLC(?:-\d+k)?$/

/** A model's name without the build it comes in: "Qwen2.5 3B Instruct". */
export function nameOf(id: string): string {
  return id.replace(BUILD, '').replaceAll('-', ' ')
}

/** 16-bit weights are computed in 16-bit floats, which a GPU has to offer (`shader-f16`) and many phones do not. */
export const needsF16 = (quantization: string): boolean => quantization.includes('f16')

const gigabytes = (megabytes: number): string => (megabytes / 1024).toFixed(1)

/** A catalogue model in the shape the rest of the app loads, shows and remembers. */
export function asTier(model: CatalogueModel): ModelTier {
  const build = model.quantization.replace(/_\d+$/, '')
  return {
    id: model.id,
    modelId: model.id,
    label: `${nameOf(model.id)} (${build})`,
    approxBytes: model.bytes,
    vramRequiredMB: model.vramMB,
    contextWindow: model.contextWindow,
    weightsUrl: `https://huggingface.co/${model.repo}`,
    blurb: `From WebLLM’s own list. Wants about ${gigabytes(model.vramMB)} GB of graphics memory.`,
    ...(needsF16(model.quantization) ? { needs: 'shader-f16' as const } : {}),
  }
}

/**
 * The models whose id has every word of `query` in it, the smallest download
 * first. No words, and it is all of them.
 */
export function findModels(query: string): CatalogueModel[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return CATALOGUE.filter((model) => {
    const id = model.id.toLowerCase()
    return words.every((word) => id.includes(word))
  }).sort((a, b) => a.bytes - b.bytes)
}
