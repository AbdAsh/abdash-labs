/**
 * Tests for the token handler behind the concierge's spoken answers.
 *
 * Nothing here reaches ElevenLabs or the database: the token request and the
 * rate limiter are handed in, so each refusal can be checked for what it costs.
 */
import { ANSWERS_PER_HOUR, DEFAULT_MODEL, DEFAULT_VOICE, handleSpeak, SPOKEN_PER_DAY, type SpeakDeps } from './speak.ts'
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
function deps(over: Partial<SpeakDeps> = {}): { deps: SpeakDeps; spent: Spent } {
  const spent: Spent = { limits: [], upstream: [] }
  return {
    spent,
    deps: {
      apiKey: 'xi-test-key',
      bucketFor: () => Promise.resolve('concierge-speak:visitor'),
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
  new Request('https://example.test/functions/v1/concierge-speak', {
    method: 'POST',
    headers: origin ? { Origin: origin } : {},
  })

Deno.test('hands an allowed page a single-use token for one spoken answer, with the voice to use', async () => {
  const { deps: d, spent } = deps()
  const res = await handleSpeak(post(), d)

  assertEquals(res.status, 200)
  assertEquals(await res.json(), { token: 'sutkn_test', voiceId: DEFAULT_VOICE, model: DEFAULT_MODEL })
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), 'https://abdash.net')
  assertEquals(res.headers.get('Cache-Control'), 'no-store')

  assertEquals(spent.upstream.length, 1)
  assertEquals(spent.upstream[0].method, 'POST')
  assertEquals(spent.upstream[0].url, 'https://api.elevenlabs.io/v1/single-use-token/tts_websocket')
  assertEquals(spent.upstream[0].key, 'xi-test-key')
})

Deno.test('names the voice and model it was configured with, so either can change without a site deploy', async () => {
  const { deps: d } = deps({ voiceId: 'voice-from-secret', model: 'eleven_turbo_v2_5' })
  const res = await handleSpeak(post('https://labs.abdash.net'), d)
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), 'https://labs.abdash.net')
  assertEquals(await res.json(), { token: 'sutkn_test', voiceId: 'voice-from-secret', model: 'eleven_turbo_v2_5' })
})

Deno.test('charges the visitor first, then the whole site', async () => {
  const { deps: d, spent } = deps()
  await handleSpeak(post(), d)
  assertEquals(spent.limits, [
    { bucket: 'concierge-speak:visitor', limit: ANSWERS_PER_HOUR, windowSec: 3600 },
    { bucket: 'concierge-speak:all', limit: SPOKEN_PER_DAY, windowSec: 86400 },
  ])
})

Deno.test("the site's daily allowance follows the plan it was configured for", async () => {
  const { deps: d, spent } = deps({ perDay: 40 })
  await handleSpeak(post(), d)
  assertEquals(spent.limits[1], { bucket: 'concierge-speak:all', limit: 40, windowSec: 86400 })
})

Deno.test('an allowance that is not a positive whole number is ignored', async () => {
  for (const perDay of [0, -3, Number.NaN, 2.5]) {
    const { deps: d, spent } = deps({ perDay })
    await handleSpeak(post(), d)
    assertEquals(spent.limits[1].limit, SPOKEN_PER_DAY, `for ${perDay}`)
  }
})

Deno.test('answers a preflight without spending anything', async () => {
  const { deps: d, spent } = deps()
  const res = await handleSpeak(
    new Request('https://example.test', { method: 'OPTIONS', headers: { Origin: 'https://abdash.net' } }),
    d,
  )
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
    const res = await handleSpeak(req, d)
    assertEquals(res.status, status)
    assertEquals(spent.limits.length + spent.upstream.length, 0, `for ${status}`)
  }
})

Deno.test('says it is not set up when there is no key, and spends nothing', async () => {
  const { deps: d, spent } = deps({ apiKey: undefined })
  const res = await handleSpeak(post(), d)
  assertEquals(res.status, 503)
  assertEquals((await res.json()).reason, 'off')
  assertEquals(spent.limits.length + spent.upstream.length, 0)
})

Deno.test('a visitor over their hourly allowance is refused before the site is charged', async () => {
  const { deps: d, spent } = deps({
    limit: (bucket, limit, windowSec) => {
      spent.limits.push({ bucket, limit, windowSec })
      return bucket === 'concierge-speak:visitor' ? Promise.reject(new RateLimitError(1200)) : Promise.resolve()
    },
  })
  const res = await handleSpeak(post(), d)
  assertEquals(res.status, 429)
  assertEquals((await res.json()).reason, 'visitor')
  assertEquals(res.headers.get('Retry-After'), '1200')
  assertEquals(spent.limits.length, 1)
  assertEquals(spent.upstream.length, 0)
})

Deno.test('the whole site over its daily allowance is refused with its own reason', async () => {
  const { deps: d, spent } = deps({
    limit: (bucket) => (bucket === 'concierge-speak:all' ? Promise.reject(new RateLimitError(50_000)) : Promise.resolve()),
  })
  const res = await handleSpeak(post(), d)
  assertEquals(res.status, 429)
  assertEquals((await res.json()).reason, 'site')
  assertEquals(res.headers.get('Retry-After'), '50000')
  assertEquals(spent.upstream.length, 0)
})

Deno.test('a refusal from ElevenLabs is a 502 that does not repeat its body', async () => {
  const { deps: d } = deps({
    fetch: () =>
      Promise.resolve(new Response('{"detail":{"status":"quota_exceeded","message":"secret-ish detail"}}', { status: 401 })),
  })
  const res = await handleSpeak(post(), d)
  assertEquals(res.status, 502)
  const body = await res.json()
  assertEquals(body.reason, 'upstream')
  assert(!JSON.stringify(body).includes('secret-ish'), 'the upstream body is not passed on')
})

Deno.test('a token response without a token is a 502 too', async () => {
  const { deps: d } = deps({ fetch: () => Promise.resolve(Response.json({})) })
  assertEquals((await handleSpeak(post(), d)).status, 502)
})
