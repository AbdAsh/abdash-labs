/**
 * concierge-speak — a single-use ElevenLabs token for speaking one of the
 * concierge's answers aloud, in place of the browser's own voice.
 *
 * Request:   POST, no body, from abdash.net or labs.abdash.net
 * Response:  { token, voiceId, model }, or { error, reason } with
 *            403 / 405 / 429 / 502 / 503
 *
 * Unauthenticated like `concierge-turn` (a visitor to abdash.net has no Supabase
 * session), so it is deployed with `--no-verify-jwt` and limited per address.
 * Secrets: `ELEVENLABS_API_KEY`; optionally `ELEVENLABS_VOICE_ID`,
 * `ELEVENLABS_TTS_MODEL` and `ELEVENLABS_SPEAK_PER_DAY`; and
 * `CONCIERGE_IP_SALT` for the buckets.
 */
import { bucketFor, checkRateLimit } from '../_shared/ratelimit.ts'
import { handleSpeak } from './speak.ts'

Deno.serve((req) =>
  handleSpeak(req, {
    apiKey: Deno.env.get('ELEVENLABS_API_KEY'),
    voiceId: Deno.env.get('ELEVENLABS_VOICE_ID'),
    model: Deno.env.get('ELEVENLABS_TTS_MODEL'),
    perDay: Number(Deno.env.get('ELEVENLABS_SPEAK_PER_DAY') ?? ''),
    fetch,
    limit: (bucket, limit, windowSec) => checkRateLimit(bucket, limit, windowSec),
    bucketFor: (r) => bucketFor(r, 'concierge-speak'),
  }).catch((e) => {
    console.error('concierge-speak:', e instanceof Error ? e.message : e)
    return new Response(JSON.stringify({ error: 'Something went wrong on the server.', reason: 'upstream' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://abdash.net' },
    })
  })
)
