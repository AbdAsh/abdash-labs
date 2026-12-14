/**
 * Which compiled library a model's weights fit.
 *
 * A model library is compiled for tensors of given names, types and shapes,
 * and runs any weights that are exactly those: the model its makers published,
 * and every fine-tune or abliteration of it packed the same way. So the list
 * of a model's tensors, boiled down to a short fingerprint, says which library
 * runs it. The catalogue carries the fingerprint of each of WebLLM's models
 * (scripts/make-catalogue.mjs works them out the same way, and
 * fingerprint.test.ts holds the two together), and a model from an address the
 * visitor gives is matched to them by its own.
 *
 * It goes by the tensors themselves, which a model cannot load without, and
 * not by what its configuration says it is: that part is filled in by hand,
 * and is sometimes copied from another model and wrong.
 */

/** As much of a model's `tensor-cache.json` as is read here. */
export interface TensorCache {
  records: Array<{
    /** The file this part of the weights is in. */
    dataPath: string
    records: Array<{ name: string; dtype: string; shape: number[] }>
  }>
}

export async function fingerprint(cache: TensorCache): Promise<string> {
  const tensors = cache.records.flatMap((file) => file.records.map((t) => `${t.name}|${t.dtype}|${t.shape.join('x')}`))
  const text = new TextEncoder().encode(tensors.sort().join('\n'))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', text))
  return Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
