/**
 * Service worker registration.
 *
 * PlaneMode is one of seven apps served from path prefixes on a single origin
 * (labs.abdash.net). A service worker registered at the origin root would
 * control every sibling app and serve them PlaneMode's cached shell. That is
 * the sharpest edge the one-origin decision introduces, and it lives here.
 *
 * These two constants are hard-coded rather than derived from
 * `import.meta.env.BASE_URL` on purpose: a build misconfiguration must not be
 * able to widen the scope to `/`. The value is asserted in sw-register.test.ts.
 */
export const SW_SCOPE = '/planemode/'
export const SW_URL = '/planemode/sw.js'

/**
 * The script every generated worker imports, by which a new build takes over
 * from the one before it: public/take-over.js, which says why. Named here so
 * that the build config and a test agree on the file.
 */
export const SW_TAKEOVER = 'take-over.js'

/** How long a new worker is given to reload this page before the page reloads itself. */
export const TAKEOVER_GRACE_MS = 1500

/**
 * The second layer of the scoping defence, consumed by `vite.config.ts` as
 * Workbox's `navigateFallbackDenylist`.
 *
 * It lives here rather than inline in the build config so that a test can
 * assert the exact regex the build ships. Any path that is not under
 * `/planemode/` matches, and a match means the worker declines to serve the
 * navigation fallback for it.
 */
export const NAVIGATE_FALLBACK_DENYLIST = [/^\/(?!planemode\/)/]

/** True only for a scope whose path is exactly `/planemode/`. */
export function isScopedToPlaneMode(scope: string | undefined | null): boolean {
  if (!scope) return false
  try {
    // The base is only used to resolve relative scopes; the origin is irrelevant.
    return new URL(scope, 'https://labs.abdash.net').pathname === SW_SCOPE
  } catch {
    return false
  }
}

/**
 * Registers the offline shell worker, scoped to `/planemode/`.
 *
 * Returns `null` — never throws — when service workers are unavailable, when
 * registration fails, or when the browser resolves a scope wider than
 * `/planemode/`. In that last case the registration is torn down first, so a
 * misconfigured `Service-Worker-Allowed` header can never leave a worker
 * controlling the sibling apps.
 */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  const container = (globalThis as { navigator?: Partial<Navigator> }).navigator?.serviceWorker
  if (!container || typeof container.register !== 'function') return null

  // Before anything is waited for: a new worker can take over at any moment,
  // registration included.
  reloadIfLeftBehind(container)

  let registration: ServiceWorkerRegistration
  try {
    registration = await container.register(SW_URL, {
      scope: SW_SCOPE,
      // The shell must be revalidated from the network when one is available,
      // otherwise a stale worker can pin an old build indefinitely.
      updateViaCache: 'none',
    })
  } catch {
    return null
  }

  if (!isScopedToPlaneMode(registration?.scope)) {
    await registration?.unregister?.().catch(() => undefined)
    return null
  }

  return registration
}

/**
 * The page's part in an update, which is a fallback.
 *
 * A new build's worker takes over as soon as it has installed, and reloads the
 * pages it takes over (public/take-over.js). That used to be done from here,
 * and it could not be relied on: the page that has to do it is the old one,
 * out of the old cache, which may have been cached before the code existed.
 *
 * What is left for the page is the browser in which a worker cannot navigate a
 * page. There the page would stay as it is, running the old build's code while
 * the new worker has already cleared the old build's files from the cache. So
 * a page that sees its worker replaced waits a moment for the reload, and if
 * it is still here, reloads itself.
 *
 * Only a page that a worker loaded can be left behind. A first visit has no
 * worker to be replaced, and is never reloaded.
 */
function reloadIfLeftBehind(container: Partial<ServiceWorkerContainer>): void {
  if (!container.controller) return

  let replaced = false
  container.addEventListener?.('controllerchange', () => {
    if (replaced) return
    replaced = true
    setTimeout(() => globalThis.location?.reload(), TAKEOVER_GRACE_MS)
  })
}
