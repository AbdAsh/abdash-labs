import { execSync } from 'node:child_process'
import { mkdirSync, cpSync, existsSync, readdirSync, rmSync, readFileSync } from 'node:fs'
import { checkRedirects, htmlHandlingFrom } from './check-redirects.mjs'
import { workerProblems } from '../apps/planemode/check-worker.mjs'

// Directories starting with `_` are not apps: `_shell` is the origin landing page
// and `_probe-*` are throwaway harnesses. Everything else in apps/ builds.
const APPS = existsSync('apps')
  ? readdirSync('apps', { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
      .map((d) => d.name)
      .sort()
  : []

// Fail before building rather than after deploying. Cloudflare validates
// _redirects server-side, so without this the feedback costs a full build and
// arrives as a wall of line numbers from the API.
if (existsSync('public/_redirects')) {
  const htmlHandling = existsSync('wrangler.jsonc')
    ? htmlHandlingFrom(readFileSync('wrangler.jsonc', 'utf8'))
    : 'auto-trailing-slash'
  const problems = checkRedirects(readFileSync('public/_redirects', 'utf8'), htmlHandling)
  if (problems.length > 0) {
    console.error(`public/_redirects is invalid under html_handling "${htmlHandling}":`)
    for (const p of problems) console.error(`  line ${p.lineNumber}: ${p.message}\n    ${p.line}`)
    process.exit(1)
  }
  console.log(`_redirects ok (html_handling: ${htmlHandling})`)
}

// Wipe first. cpSync copies over the top without removing anything, so a file
// that stops being emitted — a renamed hashed bundle, a chunk that no longer
// splits — lingers in dist/ and ships. That is not hypothetical: a stale RAG Lab
// bundle once shipped without a component that was already in the source, and
// nothing failed or warned. The only symptom was the missing element itself.
// Clearing each app's own dist/ too, because that is the artifact copied from.
rmSync('dist', { recursive: true, force: true })
mkdirSync('dist', { recursive: true })

for (const app of APPS) {
  console.log(`building ${app}`)
  rmSync(`apps/${app}/dist`, { recursive: true, force: true })
  execSync(`npm run build -w apps/${app}`, { stdio: 'inherit' })
  cpSync(`apps/${app}/dist`, `dist/${app}`, { recursive: true })
}

// PlaneMode is the one app with a service worker, and a worker that has lost
// the script it takes over with still builds and still works. It is checked
// here, on what was built, because here is where a deploy can still be stopped.
if (APPS.includes('planemode')) {
  const problems = workerProblems(readFileSync('dist/planemode/sw.js', 'utf8'), (file) =>
    existsSync(`dist/planemode/${file}`),
  )
  if (problems.length > 0) {
    console.error('planemode: the built service worker would leave returning visitors on an old build:')
    for (const problem of problems) console.error(`  ${problem}`)
    process.exit(1)
  }
  console.log('planemode: the service worker takes over from older builds')
}

// Landing page and routing rules sit at the origin root.
if (existsSync('apps/_shell')) cpSync('apps/_shell', 'dist', { recursive: true })
if (existsSync('public')) cpSync('public', 'dist', { recursive: true })

// The 404 page is plain HTML that no bundler sees, so it cannot import the
// fonts the apps bundle. It gets the three files it uses at a fixed address
// instead, copied from the same packages, so it is set in the same typeface as
// everything else on the origin and still asks no font service for anything.
const SHELL_FONTS = [
  '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2',
  '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2',
  '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-500-normal.woff2',
]
mkdirSync('dist/fonts', { recursive: true })
for (const file of SHELL_FONTS) {
  const from = `node_modules/${file}`
  if (!existsSync(from)) {
    console.error(`missing ${from} — run npm install`)
    process.exit(1)
  }
  cpSync(from, `dist/fonts/${file.split('/').pop()}`)
}
console.log(`built: ${APPS.join(', ') || '(none yet)'}`)
