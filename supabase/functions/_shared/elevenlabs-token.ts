/**
 * A single-use ElevenLabs token for a page on abdash.net, behind an origin lock
 * and two allowances.
 *
 * The concierge's voice runs in the visitor's browser: it listens through
 * ElevenLabs' realtime transcription where the browser's own recogniser cannot
 * reach its service, and it speaks answers through ElevenLabs' streaming speech.
 * The browser opens each WebSocket itself, so audio and text never pass through
 * here, and the API key never reaches the page. This hands out the token.
 *
 * Like `concierge-turn` there is no caller to charge, so each kind of token has
 * two allowances: one per visitor address an hour, and one for the whole site a
 * day. The visitor's is spent first, so that one address cannot use up the
 * site's day by being refused it over and over.
 */
import { corsHeaders } from './cors.ts'
import { RateLimitError } from './ratelimit.ts'

/** The two origins the concierge is embedded on, as in `concierge-turn`. */
export const ALLOWED_ORIGINS = new Set(['https://abdash.net', 'https://labs.abdash.net'])

export interface TokenDeps {
  /** `ELEVENLABS_API_KEY`. Without it the function says it is not set up. */
  apiKey: string | undefined
  fetch: typeof fetch
  /** One unit from a bucket; throws `RateLimitError` once the window is spent. */
  limit: (bucket: string, limit: number, windowSec: number) => Promise<void>
  /** The visitor's bucket: a salted hash of their address. */
  bucketFor: (req: Request) => Promise<string>
}

/** What one kind of token costs, and what the page is told. */
export interface TokenPlan {
  /** The function's name, for logs and the site bucket. */
  name: string
  /** Where ElevenLabs makes this kind of token, query included. */
  tokenUrl: string
  perHour: number
  perDay: number
  /** Said when there is no key. */
  off: string
  /** Said when the visitor's hour is spent. */
  visitorSpent: string
  /** Said when the site's day is spent. */
  siteSpent: string
  /** Said when ElevenLabs will not make a token. */
  refused: string
  /** Sent beside the token. */
  extra: Record<string, unknown>
}

/** Why there is no token, for the panel to say in words. */
type Reason = 'origin' | 'method' | 'off' | 'visitor' | 'site' | 'upstream'

function headersFor(origin: string | null): Record<string, string> {
  return {
    ...corsHeaders,
    'Access-Control-Allow-Origin': origin && ALLOWED_ORIGINS.has(origin) ? origin : 'https://abdash.net',
    Vary: 'Origin',
    'Cache-Control': 'no-store',
  }
}

function refuse(
  origin: string | null,
  status: number,
  reason: Reason,
  error: string,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify({ error, reason }), {
    status,
    headers: { ...headersFor(origin), 'Content-Type': 'application/json', ...extra },
  })
}

export async function handleElevenLabsToken(req: Request, deps: TokenDeps, plan: TokenPlan): Promise<Response> {
  const origin = req.headers.get('Origin')
  if (req.method === 'OPTIONS') return new Response('ok', { headers: headersFor(origin) })
  if (req.method !== 'POST') return refuse(origin, 405, 'method', 'Method not allowed.')
  if (!origin || !ALLOWED_ORIGINS.has(origin)) {
    return refuse(origin, 403, 'origin', 'This endpoint may only be called from abdash.net or labs.abdash.net.')
  }
  // Before anything is counted: a visitor should not lose part of their hour
  // to a function that cannot serve them.
  if (!deps.apiKey) return refuse(origin, 503, 'off', plan.off)

  try {
    await deps.limit(await deps.bucketFor(req), plan.perHour, 3600)
  } catch (e) {
    if (!(e instanceof RateLimitError)) throw e
    return refuse(origin, 429, 'visitor', plan.visitorSpent, { 'Retry-After': String(e.retryAfterSec) })
  }
  try {
    await deps.limit(`${plan.name}:all`, plan.perDay, 86400)
  } catch (e) {
    if (!(e instanceof RateLimitError)) throw e
    return refuse(origin, 429, 'site', plan.siteSpent, { 'Retry-After': String(e.retryAfterSec) })
  }

  let token: unknown
  try {
    const upstream = await deps.fetch(plan.tokenUrl, { method: 'POST', headers: { 'xi-api-key': deps.apiKey } })
    if (!upstream.ok) {
      // The status is enough to go on, and the body can name the account's plan.
      console.error(`${plan.name}: ElevenLabs refused a token (${upstream.status})`)
      return refuse(origin, 502, 'upstream', plan.refused)
    }
    token = ((await upstream.json()) as { token?: unknown })?.token
  } catch (e) {
    console.error(`${plan.name}: token request failed`, e instanceof Error ? e.message : e)
    return refuse(origin, 502, 'upstream', plan.refused)
  }
  if (typeof token !== 'string' || !token) return refuse(origin, 502, 'upstream', plan.refused)

  return new Response(JSON.stringify({ token, ...plan.extra }), {
    headers: { ...headersFor(origin), 'Content-Type': 'application/json' },
  })
}
