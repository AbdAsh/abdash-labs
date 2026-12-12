/*
 * How a new build of PlaneMode replaces the one before it.
 *
 * This file is not part of the page. The service worker the build generates
 * pulls it in with importScripts (vite.config.ts, `workbox.importScripts`), so
 * it runs inside every new worker, and that is the point of it.
 *
 * A new worker normally waits until every tab the old one serves is closed,
 * and until then the old one goes on answering from its cache. For an app
 * people leave open, or have installed, that means they keep whatever build
 * they first saw. PlaneMode used to get round this from the page: the page
 * told a waiting worker to take over, and reloaded itself when it had. But
 * the page that has to do that is the old page, out of the old cache. A copy
 * cached before that code was written never asks, and stays on its build
 * through every reload. A copy that has the code can still miss a worker that
 * began installing before the page was listening. Both showed as the same
 * thing: a restyle shipped, and this app went on looking as it had before.
 *
 * So the new worker does it, and needs nothing from the page it replaces:
 *
 *   1. It does not wait. As soon as it has installed it takes over.
 *   2. It reloads the pages it takes over, so that none goes on running the old
 *      build's code against this build's cache.
 *
 * A page on its first visit is not touched. It has no worker until this one,
 * so there is nothing to take over, and it is already the current build.
 */

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    // Without `includeUncontrolled` this lists the pages this worker controls,
    // which at this moment are exactly the ones it inherited.
    self.clients
      .matchAll({ type: 'window' })
      .then((pages) => pages.forEach(reload))
      .catch(() => undefined),
  )
})

/**
 * Sends a page to its own address again, which this worker then answers.
 *
 * The navigation is started and not waited for. It is answered by this worker,
 * and this worker answers nothing until it has finished activating: waiting
 * for the page inside the activation would be each waiting for the other.
 */
function reload(page) {
  try {
    const url = new URL(page.url)
    // With a fragment, the same address is a jump within the page and loads nothing.
    url.hash = ''
    Promise.resolve(page.navigate(url.href)).catch(() => undefined)
  } catch {
    // A page that cannot be navigated from here reloads itself: src/sw-register.ts.
  }
}
