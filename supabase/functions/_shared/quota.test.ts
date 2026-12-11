/**
 * Tests for the quota helper: who each call runs as, and what it is able to ask for.
 *
 * The database is not here. What is checked is the request each helper sends,
 * because that is where the hole was: a refund used to be the consume call with a
 * negative amount, sent with the visitor's own session, which meant the visitor
 * could send it too. The database side (amounts other than one refused, the
 * refund function closed to browser sessions) is `supabase/migrations/0010` and
 * is covered in `tests/rls/platform.test.ts`.
 */
import { consumeQuota, QuotaError, refundQuota } from './quota.ts'

Deno.env.set('SUPABASE_URL', 'https://project.example')
Deno.env.set('SUPABASE_ANON_KEY', 'anon-key')
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-key')

/* Local assertions: a `jsr:` import would be a network dependency for running unit tests. */

function assert(condition: unknown, message = 'condition was not met'): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`)
}

function assertEquals<T>(actual: T, expected: T, message = ''): void {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`Assertion failed${message ? ` (${message})` : ''}: ${a} !== ${e}`)
}

interface Seen {
  path: string
  authorization: string | null
  apikey: string | null
  schema: string | null
  body: unknown
}

/** Stands in for the network for one call and records what was sent. */
async function withDatabase<T>(
  respond: () => Response | Promise<Response>,
  run: () => Promise<T>,
): Promise<{ seen: Seen[]; result?: T; thrown?: unknown }> {
  const seen: Seen[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    seen.push({
      path: new URL(request.url).pathname,
      authorization: request.headers.get('authorization'),
      apikey: request.headers.get('apikey'),
      schema: request.headers.get('content-profile'),
      body: await request.json().catch(() => null),
    })
    return respond()
  }) as typeof fetch
  try {
    return { seen, result: await run() }
  } catch (thrown) {
    return { seen, thrown }
  } finally {
    globalThis.fetch = real
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

Deno.test('consuming runs as the visitor, and there is no amount to send', async () => {
  const { seen, thrown } = await withDatabase(
    () => json('ok'),
    () => consumeQuota('visitor-jwt', 'recto', 'messages'),
  )
  assertEquals(thrown, undefined)
  assertEquals(seen.length, 1)
  assertEquals(seen[0].path, '/rest/v1/rpc/consume_quota_status')
  assertEquals(seen[0].schema, 'platform')
  assertEquals(seen[0].authorization, 'Bearer visitor-jwt')
  assertEquals(seen[0].apikey, 'anon-key')
  // The whole body. A `p_amount` here would be a caller choosing how much to take.
  assertEquals(seen[0].body, { p_app: 'recto', p_key: 'messages' })
})

Deno.test('a ceiling becomes a 429 that says which ceiling', async () => {
  for (const reason of ['user_limit', 'global_limit', 'unconfigured', 'no_session'] as const) {
    const { thrown } = await withDatabase(
      () => json(reason),
      () => consumeQuota('visitor-jwt', 'critiq', 'reviews'),
    )
    assert(thrown instanceof QuotaError, `${reason} should throw a QuotaError`)
    assertEquals(thrown.status, 429)
    assertEquals(thrown.reason, reason)
  }
})

Deno.test('a refusal from the database is passed on, not read as "ok"', async () => {
  const refusal = { code: '22023', message: 'A quota is consumed one unit at a time (got -1).' }
  const { thrown } = await withDatabase(
    () => json(refusal, 400),
    () => consumeQuota('visitor-jwt', 'recto', 'messages'),
  )
  assert(thrown !== undefined, 'a database error must not pass as a successful charge')
  assertEquals((thrown as { code?: string }).code, '22023')
})

Deno.test('a refund runs as the service, for the user it is told, never as the visitor', async () => {
  const { seen, thrown } = await withDatabase(
    () => new Response(null, { status: 204 }),
    () => refundQuota('user-id-from-the-verified-session', 'raglab', 'runs'),
  )
  assertEquals(thrown, undefined)
  assertEquals(seen.length, 1)
  assertEquals(seen[0].path, '/rest/v1/rpc/refund_quota')
  assertEquals(seen[0].schema, 'platform')
  assertEquals(seen[0].authorization, 'Bearer service-key')
  assertEquals(seen[0].apikey, 'service-key')
  assertEquals(seen[0].body, {
    p_user: 'user-id-from-the-verified-session',
    p_app: 'raglab',
    p_key: 'runs',
  })
})

Deno.test('a refund that fails does not fail the request it belongs to', async () => {
  const quiet = console.error
  const logged: unknown[][] = []
  console.error = (...args: unknown[]) => void logged.push(args)
  try {
    const refused = await withDatabase(
      () => json({ code: '42501', message: 'permission denied for function refund_quota' }, 403),
      () => refundQuota('user-id', 'raglab', 'runs'),
    )
    assertEquals(refused.thrown, undefined)

    const unreachable = await withDatabase(
      () => Promise.reject(new TypeError('network is down')),
      () => refundQuota('user-id', 'raglab', 'runs'),
    )
    assertEquals(unreachable.thrown, undefined)

    // Quiet for the visitor, not for the log: a refund that fails every time is
    // somebody losing their allowance without anyone being told.
    assertEquals(logged.length, 2)
  } finally {
    console.error = quiet
  }
})
