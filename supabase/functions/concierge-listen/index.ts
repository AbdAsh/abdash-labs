/**
 * concierge-listen — a single-use ElevenLabs token for the concierge's hosted
 * listening, used when the browser's own recogniser cannot reach its service.
 *
 * Request:   POST, no body, from abdash.net or labs.abdash.net
 * Response:  { token, model, sessionSeconds }, or { error, reason } with
 *            403 / 405 / 429 / 502 / 503
 *
 * Unauthenticated like `concierge-turn` (a visitor to abdash.net has no Supabase
 * session), so it is deployed with `--no-verify-jwt` and limited per address.
 * Secrets: `ELEVENLABS_API_KEY` (a key that can make speech-to-text tokens),
 * optionally `ELEVENLABS_STT_MODEL`, and `CONCIERGE_IP_SALT` for the buckets.
 */
import { bucketFor, checkRateLimit } from '../_shared/ratelimit.ts'
import { handleListen } from './listen.ts'

Deno.serve((req) =>
  handleListen(req, {
    apiKey: Deno.env.get('ELEVENLABS_API_KEY'),
    model: Deno.env.get('ELEVENLABS_STT_MODEL'),
    fetch,
    limit: (bucket, limit, windowSec) => checkRateLimit(bucket, limit, windowSec),
    bucketFor: (r) => bucketFor(r, 'concierge-listen'),
  }).catch((e) => {
    console.error('concierge-listen:', e instanceof Error ? e.message : e)
    return new Response(JSON.stringify({ error: 'Something went wrong on the server.', reason: 'upstream' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://abdash.net' },
    })
  })
)
