/**
 * The concierge's voice: one ElevenLabs streaming-speech connection per answer.
 *
 * The voice loop on abdash.net speaks each answer as it arrives. The browser
 * opens ElevenLabs' text-to-speech WebSocket itself, feeds it the answer
 * sentence by sentence, and plays the audio as it comes back, with the timing
 * of every character so the words can appear as they are said. The text never
 * passes through here; this function only hands the page a single-use token,
 * so the API key never reaches it.
 *
 * The browser connects rather than this function because ElevenLabs' free plan
 * may refuse requests from cloud addresses, and because it is the shorter path
 * for the first sound.
 *
 * Speech is paid for by the character, so the site's daily allowance is set
 * from the account's plan (`ELEVENLABS_SPEAK_PER_DAY`). Once it is spent the
 * panel goes on in the browser's own voice.
 */
import { handleElevenLabsToken, type TokenDeps } from '../_shared/elevenlabs-token.ts'

/** Answers one visitor address may have spoken in an hour: as many as
 *  `concierge-turn` will give them. */
export const ANSWERS_PER_HOUR = 10
/**
 * Answers the whole site may have spoken in a day, unless the secret says
 * otherwise. Sized for ElevenLabs' free plan: 10,000 credits a month at half a
 * credit a character on the Flash model is 20,000 characters, and an answer of
 * three sentences runs to about 300.
 */
export const SPOKEN_PER_DAY = 3

/** Brian, from ElevenLabs' stock library: the owner's pick of three samples
 *  (Eric, Brian, Daniel) on 2026-12-18. `ELEVENLABS_VOICE_ID` overrides it. */
export const DEFAULT_VOICE = 'nPczCjzI2devNBz1zQrb'
/** The fastest of ElevenLabs' models to first sound, and the cheapest. */
export const DEFAULT_MODEL = 'eleven_flash_v2_5'

const TOKEN_URL = 'https://api.elevenlabs.io/v1/single-use-token/tts_websocket'

export interface SpeakDeps extends TokenDeps {
  /** `ELEVENLABS_VOICE_ID`. */
  voiceId?: string
  /** `ELEVENLABS_TTS_MODEL`. */
  model?: string
  /** `ELEVENLABS_SPEAK_PER_DAY`, read as a number. */
  perDay?: number
}

export function handleSpeak(req: Request, deps: SpeakDeps): Promise<Response> {
  const perDay = Number.isInteger(deps.perDay) && (deps.perDay as number) > 0 ? (deps.perDay as number) : SPOKEN_PER_DAY
  return handleElevenLabsToken(req, deps, {
    name: 'concierge-speak',
    tokenUrl: TOKEN_URL,
    perHour: ANSWERS_PER_HOUR,
    perDay,
    off: 'The natural voice is not set up.',
    visitorSpent: 'That is as many spoken answers as one visitor can have in an hour.',
    siteSpent: 'The natural voice has reached its limit for today.',
    refused: 'The speech service would not start.',
    extra: { voiceId: deps.voiceId || DEFAULT_VOICE, model: deps.model || DEFAULT_MODEL },
  })
}
