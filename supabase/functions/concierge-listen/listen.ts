/**
 * The concierge's hosted listening: one ElevenLabs realtime session at a time.
 *
 * The voice loop on abdash.net listens through the browser's own recogniser.
 * Where that cannot reach its service (Chrome answers `network` a second after
 * it starts, on networks that block Google's), the loop listens through
 * ElevenLabs' realtime transcription instead. The browser opens that WebSocket
 * itself, so the audio never passes through here; this function only hands it
 * a single-use token, so the API key never reaches the page.
 *
 * Like `concierge-turn` it has no caller to charge, so it is an origin lock and
 * two allowances: one per visitor address an hour, and one for the whole site a
 * day. Each token opens one session that ElevenLabs closes after
 * `SESSION_SECONDS`, so the day's allowance bounds the hours that can be bought.
 */
import { corsHeaders } from '../_shared/cors.ts'
import { RateLimitError } from '../_shared/ratelimit.ts'

/** The two origins the concierge is embedded on, as in `concierge-turn`. */
export const ALLOWED_ORIGINS = new Set(['https://abdash.net', 'https://labs.abdash.net'])

/** ElevenLabs closes a session opened with one of these tokens after this long.
 *  The panel's own voice session lasts five minutes. */
export const SESSION_SECONDS = 300
/** Sessions one visitor address may open in an hour. A five-minute voice
 *  session takes one, or a few when the connection drops. */
export const TOKENS_PER_HOUR = 10
/** Sessions the whole site may open in a day: at most five hours of listening,
 *  about $1.10 at the realtime rate. */
export const TOKENS_PER_DAY = 60

export const DEFAULT_MODEL = 'scribe_v2_realtime'
const TOKEN_URL = 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe'

export interface ListenDeps {
  /** `ELEVENLABS_API_KEY`. Without it the function says it is not set up. */
  apiKey: string | undefined
  /** `ELEVENLABS_STT_MODEL`, so the model can change without a site deploy. */
  model?: string
  fetch: typeof fetch
  /** One unit from a bucket; throws `RateLimitError` once the window is spent. */
  limit: (bucket: string, limit: number, windowSec: number) => Promise<void>
  /** The visitor's bucket: a salted hash of their address. */
  bucketFor: (req: Request) => Promise<string>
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

function refuse(origin: string | null, status: number, reason: Reason, error: string, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error, reason }), {
    status,
    headers: { ...headersFor(origin), 'Content-Type': 'application/json', ...extra },
  })
}

export async function handleListen(req: Request, deps: ListenDeps): Promise<Response> {
  const origin = req.headers.get('Origin')
  if (req.method === 'OPTIONS') return new Response('ok', { headers: headersFor(origin) })
  if (req.method !== 'POST') return refuse(origin, 405, 'method', 'Method not allowed.')
  if (!origin || !ALLOWED_ORIGINS.has(origin)) {
    return refuse(origin, 403, 'origin', 'This endpoint may only be called from abdash.net or labs.abdash.net.')
  }
  // Before anything is counted: a visitor should not lose part of their hour
  // to a function that cannot serve them.
  if (!deps.apiKey) return refuse(origin, 503, 'off', 'Hosted listening is not set up.')

  // The visitor's own allowance first, so that one address cannot spend the
  // site's day by being refused it over and over.
  try {
    await deps.limit(await deps.bucketFor(req), TOKENS_PER_HOUR, 3600)
  } catch (e) {
    if (!(e instanceof RateLimitError)) throw e
    return refuse(origin, 429, 'visitor', 'That is as many voice sessions as one visitor can open in an hour.', {
      'Retry-After': String(e.retryAfterSec),
    })
  }
  try {
    await deps.limit('concierge-listen:all', TOKENS_PER_DAY, 86400)
  } catch (e) {
    if (!(e instanceof RateLimitError)) throw e
    return refuse(origin, 429, 'site', 'Voice has reached its limit for today.', { 'Retry-After': String(e.retryAfterSec) })
  }

  let token: unknown
  try {
    const upstream = await deps.fetch(`${TOKEN_URL}?max_session_duration_seconds=${SESSION_SECONDS}`, {
      method: 'POST',
      headers: { 'xi-api-key': deps.apiKey },
    })
    if (!upstream.ok) {
      // The status is enough to go on, and the body can name the account's plan.
      console.error(`concierge-listen: ElevenLabs refused a token (${upstream.status})`)
      return refuse(origin, 502, 'upstream', 'The transcription service would not start a session.')
    }
    token = ((await upstream.json()) as { token?: unknown })?.token
  } catch (e) {
    console.error('concierge-listen: token request failed', e instanceof Error ? e.message : e)
    return refuse(origin, 502, 'upstream', 'The transcription service could not be reached.')
  }
  if (typeof token !== 'string' || !token) {
    return refuse(origin, 502, 'upstream', 'The transcription service would not start a session.')
  }

  return new Response(JSON.stringify({ token, model: deps.model || DEFAULT_MODEL, sessionSeconds: SESSION_SECONDS }), {
    headers: { ...headersFor(origin), 'Content-Type': 'application/json' },
  })
}
