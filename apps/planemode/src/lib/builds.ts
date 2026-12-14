import type { ModelTier } from './tiers'

/**
 * Models WebLLM does not list.
 *
 * WebLLM loads a model by name from a list. Its own list has the models it
 * publishes; a model that is somebody else's weights has to be added to it,
 * with the two things WebLLM needs to know: where the weights are, and the
 * compiled library that runs them. Weights that are a changed copy of a listed
 * model (same architecture, same quantisation) run on that model's library,
 * which is taken here from WebLLM's own record of it and never written down
 * twice: the address of a library has the WebLLM version in it, and a copy
 * kept by hand would point at the old one after an upgrade.
 *
 * The limits come from the same record (the context window WebLLM runs the
 * model at, the memory it says it needs), because they are properties of the
 * library, not of the weights.
 */

/** As much of a WebLLM model record as is read here. The rest is carried along untouched. */
export interface ModelRecordLike {
  model: string
  model_id: string
  model_lib: string
}

/**
 * WebLLM's list of models with this app's own builds after it.
 *
 * A build whose model is missing from the list is left out, as is one whose
 * weights are not on Hugging Face, and loading it then fails by name, as any
 * unknown model does. The other models are not
 * taken down with it. lib/builds.test.ts holds every build to the list of the
 * WebLLM that is installed, so that this is found out before a release and
 * not by a visitor.
 */
export function withOwnBuilds<Config extends { model_list: ModelRecordLike[] }>(
  prebuilt: Config,
  tiers: readonly Pick<ModelTier, 'modelId' | 'build'>[],
): Config {
  const ours: ModelRecordLike[] = []
  for (const tier of tiers) {
    if (!tier.build || !onHuggingFace(tier.build.weights)) continue
    // A name is taken once: never one of WebLLM's own, and not the same build twice.
    if ([...prebuilt.model_list, ...ours].some((record) => record.model_id === tier.modelId)) continue
    const base = prebuilt.model_list.find((record) => record.model_id === tier.build!.madeFrom)
    if (base) ours.push({ ...base, model: tier.build.weights, model_id: tier.modelId })
  }
  return { ...prebuilt, model_list: [...prebuilt.model_list, ...ours] }
}

/**
 * Weights are fetched from Hugging Face and from nowhere else. The four builds
 * the app puts forward are there by construction. One a visitor looked up is
 * there because that is where it was looked up, and this is where that is held
 * to, at the last step before WebLLM is told where to fetch from.
 */
function onHuggingFace(address: string): boolean {
  try {
    return new URL(address).origin === 'https://huggingface.co'
  } catch {
    return false
  }
}
