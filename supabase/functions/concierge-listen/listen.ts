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
 * Each token opens one session that ElevenLabs closes after `SESSION_SECONDS`,
 * so the day's allowance bounds the hours that can be bought.
 */
import { handleElevenLabsToken, type TokenDeps } from '../_shared/elevenlabs-token.ts'

export { ALLOWED_ORIGINS } from '../_shared/elevenlabs-token.ts'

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

export interface ListenDeps extends TokenDeps {
  /** `ELEVENLABS_STT_MODEL`, so the model can change without a site deploy. */
  model?: string
}

export function handleListen(req: Request, deps: ListenDeps): Promise<Response> {
  return handleElevenLabsToken(req, deps, {
    name: 'concierge-listen',
    tokenUrl: `${TOKEN_URL}?max_session_duration_seconds=${SESSION_SECONDS}`,
    perHour: TOKENS_PER_HOUR,
    perDay: TOKENS_PER_DAY,
    off: 'Hosted listening is not set up.',
    visitorSpent: 'That is as many voice sessions as one visitor can open in an hour.',
    siteSpent: 'Voice has reached its limit for today.',
    refused: 'The transcription service would not start a session.',
    extra: { model: deps.model || DEFAULT_MODEL, sessionSeconds: SESSION_SECONDS },
  })
}
