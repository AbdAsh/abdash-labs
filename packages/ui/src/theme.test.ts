import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { THEME_BOOT, THEME_COLOR, THEME_KEY } from './theme'

/**
 * The theme makes promises that nothing would notice breaking: a value edited
 * in theme.css still compiles, and a page that lost its one-line script still
 * renders. These hold them.
 */

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const css = readFileSync(here('./theme.css'), 'utf8')
const APPS_DIR = here('../../../apps')
const APPS = readdirSync(APPS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
  .map((d) => d.name)
  .sort()

// ── reading the stylesheet ──────────────────────────────────────────────────

/** The declarations of every rule whose selector is exactly `selector`, merged. */
function block(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const match of css.matchAll(new RegExp(`(?:^|})\\s*${escaped}\\s*{([^}]*)}`, 'gm'))) {
    for (const [, name, value] of match[1]!.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[name!] = value!.trim()
  }
  return out
}

type Mode = 'light' | 'dark'

/** The tokens an app ends up with in a theme: the base, then the theme, then the app. */
function tokens(mode: Mode, app?: string): Record<string, string> {
  return {
    ...block(':root'),
    ...(mode === 'dark' ? block(":root[data-theme='dark']") : {}),
    ...(app ? block(`:root[data-app='${app}']`) : {}),
    ...(app && mode === 'dark' ? block(`:root[data-theme='dark'][data-app='${app}']`) : {}),
  }
}

// ── WCAG contrast ───────────────────────────────────────────────────────────

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

const MODES: Mode[] = ['light', 'dark']
const AA = 4.5

describe('theme.css', () => {
  it('gives every app an accent in both themes', () => {
    // AskSheet's teal is the theme's own default, so it has no block of its own.
    for (const app of APPS.filter((a) => a !== 'asksheet')) {
      for (const selector of [`:root[data-app='${app}']`, `:root[data-theme='dark'][data-app='${app}']`]) {
        expect(Object.keys(block(selector)).sort(), selector).toEqual(['--accent', '--accent-ink', '--accent-soft'])
      }
    }
  })

  it('keeps text readable on every surface it is set on, in every app and both themes', () => {
    for (const mode of MODES) {
      for (const app of APPS) {
        const t = tokens(mode, app)
        const pairs: Array<[string, string]> = [
          // a filled button's label
          ['--on-accent', '--accent'],
          // links and selected chips
          ['--accent-ink', '--surface'],
          ['--accent-ink', '--bg'],
          ['--accent-ink', '--bg-2'],
          ['--accent-ink', '--accent-soft'],
          // body text, down to the quietest level
          ['--ink', '--accent-soft'],
          ['--ink-2', '--bg-2'],
          ['--ink-3', '--surface'],
          ['--ink-3', '--bg-2'],
        ]
        for (const [fg, bg] of pairs) {
          expect(contrast(t[fg]!, t[bg]!), `${app}, ${mode}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(AA)
        }
      }
    }
  })

  it('keeps status colours readable as text, on their own tint, and under a label', () => {
    for (const mode of MODES) {
      const t = tokens(mode)
      for (const status of ['good', 'warn', 'bad']) {
        const colour = t[`--${status}`]!
        for (const bg of ['--surface', '--bg', '--bg-2', `--${status}-soft`]) {
          expect(contrast(colour, t[bg]!), `${mode}: --${status} on ${bg}`).toBeGreaterThanOrEqual(AA)
        }
        expect(contrast(t['--on-accent']!, colour), `${mode}: label on --${status}`).toBeGreaterThanOrEqual(AA)
      }
    }
  })

  it('keeps every chart series readable as a line or a legend label', () => {
    for (const mode of MODES) {
      const t = tokens(mode)
      for (const n of [1, 2, 3, 4, 5]) {
        expect(contrast(t[`--series-${n}`]!, t['--surface']!), `${mode}: --series-${n}`).toBeGreaterThanOrEqual(AA)
      }
    }
  })

  it('names the browser-chrome colours the stylesheet actually uses', () => {
    expect(THEME_COLOR.light).toBe(tokens('light')['--bg-2'])
    expect(THEME_COLOR.dark).toBe(tokens('dark')['--bg-2'])
  })
})

describe('every page on the origin', () => {
  const pages = [
    ...APPS.map((app) => ({ app, file: `${APPS_DIR}/${app}/index.html` })),
    { app: null, file: `${APPS_DIR}/_shell/404.html` },
  ]

  it('covers all six apps', () => {
    expect(APPS).toEqual(['asksheet', 'critiq', 'graphread', 'planemode', 'raglab', 'recto'])
  })

  for (const { app, file } of pages) {
    const html = readFileSync(file, 'utf8')
    const name = app ?? 'the 404 page'

    it(`${name}: applies a remembered dark theme before the first paint`, () => {
      // The script is a copy in each file, because it has to run before any
      // bundle does. This is what keeps the copies the same as the original.
      expect(html).toContain(`<script>${THEME_BOOT}</script>`)
      expect(THEME_BOOT).toContain(`'${THEME_KEY}'`)
      // It rewrites the theme-color meta, so that has to come first.
      expect(html.indexOf('name="theme-color"')).toBeGreaterThan(-1)
      expect(html.indexOf('name="theme-color"')).toBeLessThan(html.indexOf(THEME_BOOT))
      expect(html).toContain(`<meta name="theme-color" content="${THEME_COLOR.light}" />`)
    })

    it(`${name}: asks no font service for anything`, () => {
      expect(html).not.toMatch(/fonts\.(googleapis|gstatic)\.com/)
    })

    if (app) {
      it(`${name}: names itself on <html>, so the first paint has its accent`, () => {
        expect(html).toContain(`<html lang="en" data-app="${app}">`)
      })
    }
  }
})
