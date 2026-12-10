/**
 * Light or dark, and remembering which.
 *
 * The same rules as abdash.net: light is what every visitor gets, dark is a
 * choice they make with the switch in the banner, and the operating system's
 * preference is never consulted. The choice is kept under the portfolio's own
 * key. The two sites are different origins, so it does not carry across, but
 * all six apps here share one origin and one answer.
 *
 * The attribute on <html> is the truth, not a variable in here. Each app's
 * index.html sets it from storage in a one-line script before the first paint
 * (THEME_BOOT below, checked by a test), so a visitor who chose dark never sees
 * a white flash, and anything that reads the theme reads what is on screen.
 */
import { useMemo, useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark'

export const THEME_KEY = 'abdash:theme'

/** The page colour behind the banner in each theme, for the browser's own chrome. */
export const THEME_COLOR: Record<Theme, string> = { light: '#f1f4f8', dark: '#0d1727' }

/**
 * What every index.html runs in its <head>, after the theme-color meta.
 * Light is the default, so only the other choice is stored and only it is acted on.
 */
export const THEME_BOOT =
  `try{if(localStorage.getItem('${THEME_KEY}')==='dark'){document.documentElement.dataset.theme='dark';` +
  `document.querySelector('meta[name=theme-color]')?.setAttribute('content','${THEME_COLOR.dark}')}}catch(e){}`

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

function apply(next: Theme): void {
  const root = document.documentElement
  if (next === 'dark') root.dataset.theme = 'dark'
  else delete root.dataset.theme
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', THEME_COLOR[next])
}

function remember(next: Theme): void {
  try {
    if (next === 'dark') window.localStorage.setItem(THEME_KEY, 'dark')
    else window.localStorage.removeItem(THEME_KEY)
  } catch {
    // Private mode or storage switched off: the choice lasts for this page.
  }
}

export function setTheme(next: Theme): void {
  remember(next)
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  // One cross-fade of the whole page where the browser can do it. A canvas that
  // draws its own colours redraws underneath it; see useTheme.
  if (document.startViewTransition && !still) {
    document
      .startViewTransition(() => apply(next))
      .ready.catch(() => {})
  } else {
    apply(next)
  }
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

/**
 * The theme on screen, re-rendering when it changes.
 *
 * CSS follows the theme by itself. This is for the things that cannot: a canvas
 * or a chart library that was handed literal colours has to be told to draw
 * again. Read the colours with `token()` inside the effect that depends on this.
 */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme, () => 'light')
}

/**
 * Values read from the design tokens, read again whenever the theme changes.
 * Pass a function defined once (at module level): it is a dependency.
 */
export function useThemed<T>(read: (theme: Theme) => T): T {
  const theme = useTheme()
  return useMemo(() => read(theme), [read, theme])
}

/** The current value of a design token, e.g. token('--ink'), as the browser resolved it. */
export function token(name: string, el: Element = document.documentElement): string {
  return getComputedStyle(el).getPropertyValue(name).trim()
}

/** What a chart needs from the theme, read at the moment of drawing. */
export interface ChartColors {
  /** Titles and values. */
  ink: string
  /** Axis labels and legends. */
  muted: string
  /** Grid lines and rules. */
  grid: string
  /** The app's accent, for a chart with one series. */
  accent: string
  /** Categorical colours, in the order to use them. */
  series: string[]
  /** The interface font, as a CSS font-family list. */
  font: string
}

export function chartColors(): ChartColors {
  return {
    ink: token('--ink'),
    muted: token('--ink-3'),
    grid: token('--line'),
    accent: token('--accent'),
    series: [1, 2, 3, 4, 5].map((n) => token(`--series-${n}`)),
    font: token('--f-sans'),
  }
}

/**
 * The same colours as a Vega-Lite `config`, for the apps that chart with it.
 *
 * Plain data: nothing here imports Vega. A spec's own config still wins, so a
 * chart that names a colour keeps it. Charts are drawn on a canvas, so call
 * this when drawing and draw again when `useTheme()` changes.
 */
export function vegaTheme(c: ChartColors = chartColors()): Record<string, unknown> {
  const axis = {
    labelColor: c.muted,
    titleColor: c.ink,
    gridColor: c.grid,
    domainColor: c.grid,
    tickColor: c.grid,
    labelFontSize: 12,
    titleFontSize: 12,
    titleFontWeight: 500,
    titlePadding: 8,
  }
  return {
    background: 'transparent',
    font: c.font,
    axis,
    legend: { labelColor: c.muted, titleColor: c.ink, labelFontSize: 12, titleFontSize: 12, titleFontWeight: 500 },
    title: { color: c.ink, fontWeight: 600 },
    header: { labelColor: c.muted, titleColor: c.ink },
    // One series takes the app's accent; several take the categorical series.
    mark: { color: c.accent },
    range: { category: c.series },
    view: { stroke: 'transparent' },
  }
}
