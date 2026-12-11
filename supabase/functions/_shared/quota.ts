import { callerClient, serviceClient } from './auth.ts'

/** Which ceiling refused the request. Returned by `platform.consume_quota_status`. */
export type QuotaStatus =
  | 'ok'
  | 'user_limit'
  | 'global_limit'
  | 'unconfigured'
  | 'no_session'

export class QuotaError extends Error {
  status = 429
  constructor(
    readonly reason: Exclude<QuotaStatus, 'ok'>,
    app: string,
    key: string,
  ) {
    super(QuotaError.describe(reason, app, key))
    this.name = 'QuotaError'
  }

  /** The distinction is not cosmetic. Telling someone to sign in for a higher
   *  limit is actively wrong when the platform itself is out of budget — they
   *  would sign in and still get nothing. */
  private static describe(reason: string, app: string, key: string): string {
    switch (reason) {
      case 'user_limit':
        return `Daily limit reached for ${app}:${key}. Sign in to raise your limit.`
      case 'global_limit':
        return (
          `${app} has reached its daily limit across all visitors and will reset ` +
          'tomorrow. This is a spending cap on a personal project, not a fault ' +
          'with your request — signing in will not raise it.'
        )
      case 'unconfigured':
        return `No quota is configured for ${app}:${key}, so the request was refused.`
      case 'no_session':
        return 'No session. Reload the page to start one.'
      default:
        return `Request refused for ${app}:${key}.`
    }
  }
}

/**
 * Consumes one unit of a daily meter, throwing 429 when either ceiling is hit.
 *
 * Runs as the caller so the RPC derives their tier from their own JWT — the
 * function is SECURITY DEFINER, which is what lets it touch the counter tables
 * without the caller having any grant on them.
 *
 * Always one unit, and there is no parameter for another amount: the database
 * refuses anything else (migration 0010), because a caller-chosen amount is how
 * a visitor used to hand themselves quota back.
 */
export async function consumeQuota(jwt: string, app: string, key: string): Promise<void> {
  const { data, error } = await callerClient(jwt)
    .schema('platform')
    .rpc('consume_quota_status', { p_app: app, p_key: key })
  if (error) throw error

  const status = (data ?? 'unconfigured') as QuotaStatus
  if (status !== 'ok') throw new QuotaError(status, app, key)
}

/**
 * Gives one unit back. Used for refunds — RAG Lab returns a run when the
 * embedding provider errored before any vectors were bought, so an upstream
 * hiccup does not cost someone their allowance for the day.
 *
 * This is the one quota call that does not run as the caller, and it must not.
 * A refund the caller can make is a refund a visitor can make from the browser,
 * as often as they like; that was the hole migration 0010 closed. So it goes
 * through the service role to `platform.refund_quota`, which no browser session
 * may execute.
 *
 * `userId` must be `caller.userId` from `getCaller()`: the id read from a
 * session this function verified. Never a field of the request body.
 *
 * Deliberately swallows its own errors: a failed refund must never turn a
 * successful request into a failed one. It says so in the log instead, because
 * a refund that fails every time is a visitor quietly losing their allowance.
 */
export async function refundQuota(userId: string, app: string, key: string): Promise<void> {
  try {
    const { error } = await serviceClient()
      .schema('platform')
      .rpc('refund_quota', { p_user: userId, p_app: app, p_key: key })
    if (error) console.error(`quota: could not refund ${app}:${key}`, error.message)
  } catch (e) {
    console.error(`quota: could not refund ${app}:${key}`, e instanceof Error ? e.message : e)
  }
}
