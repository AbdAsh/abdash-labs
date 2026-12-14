import { describe, expect, it } from 'vitest'
// The same fingerprint as the catalogue was made with, from the script that makes it.
import { fingerprint as madeWith } from '../../scripts/make-catalogue.mjs'
import { fingerprint, type TensorCache } from './fingerprint'

const tensor = (name: string, shape: number[], dtype = 'float32') => ({ name, shape, dtype })
const cache = (...shards: ReturnType<typeof tensor>[][]): TensorCache => ({
  records: shards.map((records, i) => ({ dataPath: `params_shard_${i}.bin`, records })),
})

const small = cache(
  [tensor('model.embed.q_weight', [1000, 64], 'uint32'), tensor('model.embed.q_scale', [1000, 2])],
  [tensor('model.layers.0.w', [64, 64], 'uint32'), tensor('model.norm.weight', [64])],
)

/**
 * A model's fingerprint says which compiled library its weights fit: the one
 * made for tensors of these names, types and shapes. The catalogue carries one
 * for each of WebLLM's models, and a model from an address is matched to them
 * by its own, so the two have to be worked out the same way.
 */
describe('a model’s fingerprint', () => {
  it('is worked out the way the catalogue’s was', async () => {
    expect(await fingerprint(small)).toBe(madeWith(small))
    expect(await fingerprint(small)).toMatch(/^[0-9a-f]{16}$/)
  })

  it('does not depend on how the tensors are spread over the files, or in what order', async () => {
    const reshuffled = cache(
      [tensor('model.norm.weight', [64])],
      [tensor('model.layers.0.w', [64, 64], 'uint32'), tensor('model.embed.q_scale', [1000, 2])],
      [tensor('model.embed.q_weight', [1000, 64], 'uint32')],
    )
    expect(await fingerprint(reshuffled)).toBe(await fingerprint(small))
  })

  it('is another for a tensor of another shape, type or name, or one more or fewer', async () => {
    const mine = await fingerprint(small)
    const withShape = cache([tensor('model.embed.q_weight', [1000, 128], 'uint32'), tensor('model.embed.q_scale', [1000, 2])], small.records[1]!.records)
    const withType = cache([tensor('model.embed.q_weight', [1000, 64], 'uint16'), tensor('model.embed.q_scale', [1000, 2])], small.records[1]!.records)
    const withName = cache([tensor('model.embeddings.q_weight', [1000, 64], 'uint32'), tensor('model.embed.q_scale', [1000, 2])], small.records[1]!.records)
    const withMore = cache(small.records[0]!.records, [...small.records[1]!.records, tensor('lm_head.weight', [1000, 64])])
    for (const other of [withShape, withType, withName, withMore]) expect(await fingerprint(other)).not.toBe(mine)
  })
})
