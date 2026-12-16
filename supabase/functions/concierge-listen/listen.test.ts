/**
 * Tests for the token handler behind the concierge's hosted listening.
 *
 * Nothing here reaches ElevenLabs or the database: the token request and the
 * rate limiter are handed in, so each refusal can be checked for what it costs.
 */
import { handleListen, type ListenDeps, SESSION_SECONDS, TOKENS_PER_DAY, TOKENS_PER_HOUR } from './listen.ts'
import { RateLimitError } from '../_shared/ratelimit.ts'

function assert(condition: unknown, message = 'condition was not met'): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`)
}

function assertEquals<T>(actual: T, expected: T, message = ''): void {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`Expected ${e}, got ${a}${message ? ` — ${message}` : ''}`)
}

interface Spent {
  limits: Array<{ bucket: string; limit: number; windowSec: number }>
  upstream: Array<{ url: string; key: string | null; method: string }>
}

/** Deps that record what was spent, with each part replaceable. */
function deps(over: Partial<ListenDeps> = {}): { deps: ListenDeps; spent: Spent } {
  const spent: Spent = { limits: [], upstream: [] }
  return {
    spent,
    deps: {
      apiKey: 'xi-test-key',
      bucketFor: () => Promise.resolve('concierge-listen:visitor'),
      limit: (bucket, limit, windowSec) => {
        spent.limits.push({ bucket, limit, windowSec })
        return Promise.resolve()
      },
      fetch: (input, init) => {
        const req = new Request(input, init)
        spent.upstream.push({ url: req.url, key: req.headers.get('xi-api-key'), method: req.method })
        return Promise.resolve(Response.json({ token: 'sutkn_test' }))
      },
      ...over,
    },
  }
}

const post = (origin: string | null = 'https://abdash.net') =>
  new Request('https://example.test/functions/v1/concierge-listen', {
    method: 'POST',
    headers: origin ? { Origin: origin } : {},
  })

Deno.test('hands an allowed page a single-use token for one realtime session', async () => {
  const { deps: d, spent } = deps()
  const res = await handleListen(post(), d)

  assertEquals(res.status, 200)
  assertEquals(await res.json(), { token: 'sutkn_test', model: 'scribe_v2_realtime', sessionSeconds: SESSION_SECONDS })
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), 'https://abdash.net')
  assertEquals(res.headers.get('Cache-Control'), 'no-store')

  assertEquals(spent.upstream.length, 1)
  assertEquals(spent.upstream[0].method, 'POST')
  assertEquals(
    spent.upstream[0].url,
    `https://api.elevenlabs.io/v1/single-use-token/realtime_scribe?max_session_duration_seconds=${SESSION_SECONDS}`,
  )
  assertEquals(spent.upstream[0].key, 'xi-test-key')
})

Deno.test('serves the labs origin too, and names the model it was configured with', async () => {
  const { deps: d } = deps({ model: 'scribe_v3_live' })
  const res = await handleListen(post('https://labs.abdash.net'), d)
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), 'https://labs.abdash.net')
  assertEquals((await res.json()).model, 'scribe_v3_live')
})

Deno.test('charges the visitor first, then the whole site', async () => {
  const { deps: d, spent } = deps()
  await handleListen(post(), d)
  assertEquals(spent.limits, [
    { bucket: 'concierge-listen:visitor', limit: TOKENS_PER_HOUR, windowSec: 3600 },
    { bucket: 'concierge-listen:all', limit: TOKENS_PER_DAY, windowSec: 86400 },
  ])
})

Deno.test('answers a preflight without spending anything', async () => {
  const { deps: d, spent } = deps()
  const res = await handleListen(new Request('https://example.test', { method: 'OPTIONS', headers: { Origin: 'https://abdash.net' } }), d)
  assertEquals(res.status, 200)
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), 'https://abdash.net')
  assertEquals(spent.limits.length + spent.upstream.length, 0)
})

Deno.test('refuses any other page, and any method but POST, without spending', async () => {
  for (const [req, status] of [
    [post('https://evil.example'), 403],
    [post(null), 403],
    [new Request('https://example.test', { method: 'GET', headers: { Origin: 'https://abdash.net' } }), 405],
  ] as const) {
    const { deps: d, spent } = deps()
    const res = await handleListen(req, d)
    assertEquals(res.status, status)
    assertEquals(spent.limits.length + spent.upstream.length, 0, `for ${status}`)
  }
})

Deno.test('says it is not set up when there is no key, and spends nothing', async () => {
  const { deps: d, spent } = deps({ apiKey: undefined })
  const res = await handleListen(post(), d)
  assertEquals(res.status, 503)
  assertEquals((await res.json()).reason, 'off')
  assertEquals(spent.limits.length + spent.upstream.length, 0)
})

Deno.test('a visitor over their hourly allowance is refused before the site is charged', async () => {
  const { deps: d, spent } = deps({
    limit: (bucket, limit, windowSec) => {
      spent.limits.push({ bucket, limit, windowSec })
      return bucket === 'concierge-listen:visitor' ? Promise.reject(new RateLimitError(1200)) : Promise.resolve()
    },
  })
  const res = await handleListen(post(), d)
  assertEquals(res.status, 429)
  const body = await res.json()
  assertEquals(body.reason, 'visitor')
  assertEquals(res.headers.get('Retry-After'), '1200')
  assertEquals(spent.limits.length, 1)
  assertEquals(spent.upstream.length, 0)
})

Deno.test('the whole site over its daily allowance is refused with its own reason', async () => {
  const { deps: d, spent } = deps({
    limit: (bucket) => (bucket === 'concierge-listen:all' ? Promise.reject(new RateLimitError(50_000)) : Promise.resolve()),
  })
  const res = await handleListen(post(), d)
  assertEquals(res.status, 429)
  assertEquals((await res.json()).reason, 'site')
  assertEquals(spent.upstream.length, 0)
})

Deno.test('a refusal from ElevenLabs is a 502 that does not repeat its body', async () => {
  const { deps: d } = deps({
    fetch: () => Promise.resolve(new Response('{"detail":{"status":"quota_exceeded","message":"secret-ish detail"}}', { status: 401 })),
  })
  const res = await handleListen(post(), d)
  assertEquals(res.status, 502)
  const body = await res.json()
  assertEquals(body.reason, 'upstream')
  assert(!JSON.stringify(body).includes('secret-ish'), 'the upstream body is not passed on')
})

Deno.test('a token response without a token is a 502 too', async () => {
  const { deps: d } = deps({ fetch: () => Promise.resolve(Response.json({})) })
  assertEquals((await handleListen(post(), d)).status, 502)
})
