import { describe, it, expect } from 'vitest'
import { anonUser, freshUser } from './helpers'

// Every call chains .schema('platform') explicitly — `helpers.ts` is shared with
// every app's RLS suite and must not pin a default schema.
//
// Two tests below use `freshUser()` rather than the pool. Both are about state
// that only a never-before-seen account has: the signup trigger firing, and a
// daily quota counter still sitting at zero. A pooled identity survives between
// runs, so on the second run of any given day it would already have spent the
// quota and the assertion would fail for a reason that has nothing to do with
// the code under test.
describe('platform RLS', () => {
  it('creates a profile row for a new anonymous user', async () => {
    const { db, userId } = await freshUser()
    const { data } = await db.schema('platform')
      .from('profiles').select('id').eq('id', userId).single()
    expect(data?.id).toBe(userId)
  })

  it('hides one user profile from another', async () => {
    const a = await anonUser()
    const b = await anonUser()
    const { data } = await b.db.schema('platform')
      .from('profiles').select('id').eq('id', a.userId)
    expect(data).toEqual([])
  })

  it('grants the anon tier by default and enforces it', async () => {
    const { db } = await anonUser()
    const { data: limit } = await db.schema('platform')
      .rpc('quota_for', { p_app: 'recto', p_key: 'notebooks' })
    expect(limit).toBe(1)
  })

  it('returns false once a daily rate limit is exceeded', async () => {
    const { db } = await freshUser()
    // critiq anon reviews = 1
    const first = await db.schema('platform')
      .rpc('consume_quota', { p_app: 'critiq', p_key: 'reviews', p_amount: 1 })
    const second = await db.schema('platform')
      .rpc('consume_quota', { p_app: 'critiq', p_key: 'reviews', p_amount: 1 })
    expect(first.data).toBe(true)
    expect(second.data).toBe(false)
  })

  // The two below are the hole migration 0010 closed. `consume_quota` used to
  // add whatever amount it was handed, so a negative one gave quota back: to the
  // caller, and to the ceiling every visitor shares. Any session could send it.
  it('refuses any amount other than one, and charges nothing for the attempt', async () => {
    const { db, userId } = await anonUser()
    const used = async () => {
      const { data } = await db.schema('platform')
        .from('usage_counters').select('count')
        .eq('user_id', userId).eq('app', 'recto').eq('key', 'messages')
      return (data ?? []).reduce((sum, row) => sum + (row.count as number), 0)
    }

    const before = await used()
    for (const amount of [-1000, -1, 0, 2]) {
      const { data, error } = await db.schema('platform')
        .rpc('consume_quota', { p_app: 'recto', p_key: 'messages', p_amount: amount })
      expect(error?.code, `an amount of ${amount}`).toBe('22023')
      expect(data).toBeNull()
    }
    expect(await used()).toBe(before)
  })

  it('does not let a visitor give themselves a unit back', async () => {
    const { db, userId } = await anonUser()
    const { error } = await db.schema('platform')
      .rpc('refund_quota', { p_user: userId, p_app: 'recto', p_key: 'messages' })
    // Permission denied. The function exists; a browser session may not run it.
    expect(error?.code).toBe('42501')
  })

  it('fails closed for an unconfigured quota key', async () => {
    const { db } = await anonUser()
    const { data } = await db.schema('platform')
      .rpc('consume_quota', { p_app: 'nope', p_key: 'nope', p_amount: 1 })
    expect(data).toBe(false)
  })
})
