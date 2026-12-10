/**
 * The strip across the top of every page on labs.abdash.net.
 *
 * These are live demos on a real account with real spend caps, changing while
 * people look at them. Saying so up front is not a disclaimer: it sets the
 * expectation that something might be mid-change, which is a different and much
 * better first impression than someone hitting a rough edge and concluding the
 * work is sloppy.
 *
 * It also carries the one control every app shares, the theme switch, at its
 * end. The same sun and moon as the portfolio's header, and the same meaning:
 * pressed is dark.
 *
 * In normal flow and `sticky`, deliberately not `fixed`. A fixed bar overlaps
 * whatever is beneath it, and this origin has layouts that fill the viewport:
 * they would be pushed under it and lose their last 40 pixels. Sticky occupies
 * real space, so everything below simply starts lower, and the layouts that
 * measure themselves against the viewport subtract `--labs-banner-h`.
 *
 * Zero dependencies beyond React. PlaneMode renders this too.
 */
import { useId } from 'react'
import { setTheme, useTheme } from './theme'

const SOURCE = 'https://github.com/AbdAsh/abdash-labs'

/* Every custom property carries a literal fallback, so the strip is still
   legible if it is ever mounted somewhere theme.css was not loaded. */
const CSS = `
.labs-devbar {
  position: sticky;
  inset-block-start: 0;
  z-index: 2147482000;
  display: grid;
  grid-template-columns: minmax(32px, 1fr) minmax(0, auto) minmax(32px, 1fr);
  align-items: center;
  block-size: var(--labs-banner-h, 40px);
  padding-inline: .5rem;
  font: 500 .8125rem/1.2 var(--f-sans, ui-sans-serif, system-ui, sans-serif);
  color: var(--ink-2, #3e4c63);
  background: var(--bg-2, #f1f4f8);
  border-block-end: 1px solid var(--line, #dce2e9);
}

.labs-devbar__status {
  grid-column: 2;
  display: flex;
  align-items: center;
  gap: .5rem;
  min-inline-size: 0;
  white-space: nowrap;
}

.labs-devbar__dot {
  inline-size: 7px;
  block-size: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--accent, #007574);
  animation: labs-devbar-pulse 2s ease-in-out infinite;
}
@keyframes labs-devbar-pulse { 0%, 100% { opacity: .35 } 50% { opacity: 1 } }

.labs-devbar__label {
  color: var(--ink, #0a264f);
  font-weight: 600;
}

.labs-devbar__long {
  overflow: hidden;
  text-overflow: ellipsis;
}

.labs-devbar a {
  color: inherit;
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}
.labs-devbar a:hover { color: var(--ink, #0a264f); }

/* An app may style every <button> on the page. This one is not the app's, so
   it starts from nothing and is selected firmly enough to stay that way. */
.labs-devbar button.labs-devbar__theme {
  all: unset;
  box-sizing: border-box;
  grid-column: 3;
  justify-self: end;
  display: inline-grid;
  place-items: center;
  inline-size: 32px;
  block-size: 32px;
  border-radius: 50%;
  color: var(--ink-2, #3e4c63);
  cursor: pointer;
  transition: background-color .16s cubic-bezier(.2, 0, .38, .9), color .16s cubic-bezier(.2, 0, .38, .9);
}
.labs-devbar button.labs-devbar__theme:hover:not(:disabled) {
  background: var(--fill-2, #e4e8ec);
  color: var(--ink, #0a264f);
}
.labs-devbar button.labs-devbar__theme:focus-visible {
  outline: 2px solid var(--ink, #0a264f);
  outline-offset: 2px;
}
.labs-devbar__theme svg {
  inline-size: 18px;
  block-size: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* The sentence is the first thing to go: the label and the pulse already say
   the important part, and a wrapped two-line bar on a phone costs more than it
   returns. */
@media (max-width: 40rem) {
  .labs-devbar__long { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .labs-devbar__dot { animation: none; opacity: 1; }
  .labs-devbar button.labs-devbar__theme { transition: none; }
}
@media print { .labs-devbar { display: none; } }
`

/* Lucide's sun and moon, the icons the portfolio uses for the same switch. */
function Sun() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  )
}

function Moon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401" />
    </svg>
  )
}

export function DevBanner() {
  const id = useId()
  const dark = useTheme() === 'dark'
  return (
    <>
      <style id={`labs-devbar-${id}`}>{CSS}</style>
      <div className="labs-devbar">
        <div className="labs-devbar__status" role="status">
          <span className="labs-devbar__dot" aria-hidden="true" />
          <span className="labs-devbar__label">In development</span>
          <span className="labs-devbar__long">
            Live demos, actively being built — things may change or briefly break.{' '}
            <a href={SOURCE} rel="noreferrer">
              Source
            </a>
          </span>
        </div>
        <button
          type="button"
          className="labs-devbar__theme"
          aria-pressed={dark}
          aria-label="Dark theme"
          title="Dark theme"
          onClick={() => setTheme(dark ? 'light' : 'dark')}
        >
          {dark ? <Moon /> : <Sun />}
        </button>
      </div>
    </>
  )
}
