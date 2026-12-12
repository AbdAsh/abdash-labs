/**
 * Checks the service worker a build of PlaneMode produced, before it is
 * deployed. Run by scripts/build-all.mjs on the built files.
 *
 * The worker has to import public/take-over.js, the script by which a new
 * build takes over from the copy a visitor already has. If that one line of
 * the build config is lost, nothing fails and nothing looks wrong: the app
 * builds, installs and works offline, and every returning visitor is shown
 * the build they first saw until they close every tab. A restyle shipped like
 * that once. No test builds the worker, so the build checks what it made.
 */

/**
 * @param {string} workerSource  the contents of the built sw.js
 * @param {(file: string) => boolean} built  whether a file is in the build output
 * @returns {string[]} what is wrong, empty when nothing is
 */
export function workerProblems(workerSource, built) {
  const problems = []
  if (!/importScripts\(\s*["']take-over\.js["']\s*\)/.test(workerSource)) {
    problems.push('sw.js does not import take-over.js (vite.config.ts, workbox.importScripts)')
  }
  if (!built('take-over.js')) {
    problems.push('take-over.js is not in the build output (it lives in public/)')
  }
  // It is fetched with the worker, as a part of it. In the precache it would
  // be listed as one more file of the app, which it is not.
  if (/["']take-over\.js["']\s*,\s*revision/.test(workerSource) || /url:\s*["']take-over\.js["']/.test(workerSource)) {
    problems.push('take-over.js is in the precache list (vite.config.ts, workbox.globIgnores)')
  }
  return problems
}
