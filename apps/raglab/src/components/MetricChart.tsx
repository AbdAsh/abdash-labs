import { useEffect, useRef, useState } from 'react'
import { chartColors, useTheme, vegaTheme } from '@labs/ui'
import { chunkerLabel } from '../lib/chunkers'
import type { ConfigResult } from '../lib/engine'

/**
 * MRR against chunk size, grouped by chunking strategy.
 *
 * This is the one chart worth drawing: chunk size is the parameter practitioners
 * pick by folklore, and the curve for each strategy is exactly the thing folklore
 * cannot tell them. Vega-Lite is loaded on demand — it is a large dependency and
 * nobody needs it before a run finishes.
 *
 * The chart is drawn on a canvas, so it cannot follow the theme by itself: its
 * colours are read from the design tokens when it is drawn, and it is drawn
 * again when the theme changes.
 */
export function MetricChart({ results }: { results: ConfigResult[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const theme = useTheme()

  useEffect(() => {
    if (!ref.current || results.length === 0) return
    let cancelled = false
    const container = ref.current

    const values = results.map((r) => ({
      size: r.config.size,
      mrr: Number(r.mrr.toFixed(4)),
      hitRate: Number(r.hitRate.toFixed(4)),
      strategy: chunkerLabel(r.config.chunker),
      overlap: r.config.overlap,
      model: r.config.model,
    }))

    void (async () => {
      try {
        const { default: embed } = await import('vega-embed')
        // Canvas text is drawn once, in whatever font is ready at that moment.
        await document.fonts?.ready
        if (cancelled) return
        const c = chartColors()
        await embed(container, {
          $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
          description: 'Mean reciprocal rank against chunk size, grouped by chunking strategy',
          data: { values },
          width: 'container',
          height: 260,
          background: 'transparent',
          mark: { type: 'line', point: true, strokeWidth: 2 },
          encoding: {
            x: {
              field: 'size',
              type: 'quantitative',
              title: 'Chunk size (characters)',
              scale: { zero: false, nice: true },
            },
            y: { field: 'mrr', type: 'quantitative', title: 'MRR', scale: { domain: [0, 1] } },
            color: { field: 'strategy', type: 'nominal', title: 'Strategy' },
            strokeDash: {
              field: 'model',
              type: 'nominal',
              title: 'Model',
              // A line sample in the ink colour: the default is a black dot,
              // which says nothing about a dash and vanishes on a dark page.
              legend: { symbolType: 'stroke', symbolStrokeColor: c.ink, symbolFillColor: 'transparent', symbolStrokeWidth: 2 },
            },
            tooltip: [
              { field: 'strategy', title: 'Strategy' },
              { field: 'size', title: 'Size' },
              { field: 'overlap', title: 'Overlap' },
              { field: 'model', title: 'Model' },
              { field: 'mrr', title: 'MRR' },
              { field: 'hitRate', title: 'Hit rate', format: '.0%' },
            ],
          },
          config: vegaTheme(c),
        }, { actions: false, renderer: 'canvas' })
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()

    return () => { cancelled = true }
  }, [results, theme])

  if (results.length === 0) return null

  return (
    <section className="panel">
      <h2>MRR by chunk size</h2>
      {failed
        ? <p className="warn">The chart could not load. The table above has the same numbers.</p>
        : <div className="chart" ref={ref} />}
    </section>
  )
}
