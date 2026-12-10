/**
 * The one thing every app in this origin has in common.
 *
 * Six apps with six accents and a reviewer who arrived from a deep link and may
 * not know whose work they are looking at. This is the attribution. With the
 * banner it is deliberately the only shared chrome: anything more would flatten
 * identities the apps earned.
 *
 * Reads the theme's tokens but does not require them: every custom property
 * below carries a literal fallback, so the byline is still legible if it is
 * ever mounted somewhere theme.css was not loaded.
 *
 * Zero dependencies beyond React, and no import from `@labs/platform`. PlaneMode
 * ships this too, and its whole claim is that no server is involved; pulling a
 * Supabase client into its bundle through a footer would be a quiet lie.
 */
import { useId } from 'react'

const HOME = 'https://abdash.net'
const SOURCE = 'https://github.com/AbdAsh/abdash-labs'
const LABS = 'https://abdash.net/#labs'

const CSS = `
.labs-byline {
  position: fixed;
  inset-block-end: 0;
  inset-inline-end: 0;
  z-index: 2147483000;
  display: flex;
  gap: .625rem;
  align-items: center;
  margin: 0;
  padding: .4rem .85rem;
  font: 400 .8125rem/1.4 var(--f-sans, ui-sans-serif, system-ui, sans-serif);
  color: var(--ink-2, #3e4c63);

  /* Opaque, never tinted glass. This is a fixed element sitting on top of
     scrolling content, and through a translucent strip the page text underneath
     reads straight through: two overlapping sentences competing in the same 20
     pixels. A backdrop-filter does not save it either: blurring text you can
     still see is not the same as not seeing it. So: a solid surface with a
     hairline, like every other sheet on the page. */
  background: var(--surface, #ffffff);
  border-start-start-radius: var(--r-md, 14px);
  border-block-start: 1px solid var(--line, #dce2e9);
  border-inline-start: 1px solid var(--line, #dce2e9);
}

.labs-byline a {
  color: inherit;
  text-decoration: none;
  border-block-end: 1px solid transparent;
  padding-block-end: 1px;
  transition: color .16s cubic-bezier(.2, 0, .38, .9), border-color .16s cubic-bezier(.2, 0, .38, .9);
}
.labs-byline a:hover,
.labs-byline a:focus-visible {
  color: var(--ink, #0a264f);
  border-block-end-color: var(--accent, currentColor);
}
.labs-byline .labs-byline__name { font-weight: 600; color: var(--ink, #0a264f); }
.labs-byline__sep { color: var(--line-2, #9da4b0); }

/* Out of the way where a fixed strip costs the most room. */
@media (max-width: 34rem) {
  .labs-byline { font-size: .75rem; padding: .3rem .6rem; gap: .45rem; }
  .labs-byline__hide-sm { display: none; }
}
@media print { .labs-byline { display: none; } }
@media (prefers-reduced-motion: reduce) { .labs-byline a { transition: none; } }
`

export interface BylineProps {
  /** Present when the byline is inside an app, which changes what the exit says. */
  app?: string
}

export function Byline({ app }: BylineProps) {
  const id = useId()
  return (
    <>
      <style id={`labs-byline-${id}`}>{CSS}</style>
      <footer className="labs-byline" aria-label="About this project">
        <span>
          Built by{' '}
          <a className="labs-byline__name" href={HOME}>
            Abdulrahman Mahmutoglu
          </a>
        </span>
        <span className="labs-byline__sep labs-byline__hide-sm" aria-hidden="true">
          ·
        </span>
        <a className="labs-byline__hide-sm" href={SOURCE} rel="noreferrer">
          Source
        </a>
        <span className="labs-byline__sep" aria-hidden="true">
          ·
        </span>
        {/* Inside an app this is a way out, so it says where it goes. It points
            straight at the portfolio's Labs chapter rather than at
            labs.abdash.net, which now only redirects there — no reason to make
            the visitor take two hops. */}
        <a href={LABS}>{app ? 'Back to labs' : 'abdash labs'}</a>
      </footer>
    </>
  )
}
