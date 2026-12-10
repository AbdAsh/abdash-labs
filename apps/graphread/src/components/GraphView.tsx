import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ForceGraph2D from 'react-force-graph-2d'
import { token, useThemed } from '@labs/ui'
import { degrees, neighbourhood, type Graph } from '../lib/graph'
import { ENTITY_TYPES, type EntityType } from '../lib/validate'

/**
 * The force-directed canvas.
 *
 * 2D rather than 3D on purpose — a 3D graph is prettier in a screenshot and
 * worse to read, because occlusion hides exactly the edges you are trying to
 * follow.
 *
 * react-force-graph mutates the objects it is handed: it writes x/y/vx/vy onto
 * nodes and swaps link `source`/`target` from ids to node references. So it is
 * never given the application's own graph — only the simulation nodes this
 * component owns.
 *
 * Those simulation nodes are *reused* between renders rather than rebuilt, and
 * that is the difference between the live-growth demo working and not. A fresh
 * object for an existing id reads to the simulation as a brand new node with no
 * position, so every chunk that lands would fling the whole layout apart and
 * re-settle it. Keeping the object keeps its position and velocity, and the
 * graph grows by accretion — which is the thing that is nice to watch.
 *
 * A canvas does not follow the theme by itself. Every colour drawn here is read
 * from the design tokens (`readPaint`), and read again when the theme changes,
 * so the graph is ink on a white page in one theme and light on dark in the
 * other, with the same entity colours as the filter bar.
 */

/** Everything the canvas draws with, resolved from the tokens. */
interface Paint {
  types: Record<EntityType, string>
  /** Labels, and the ring and the edge that are selected. */
  ink: string
  /** Drawn behind a label, so it stays readable where it crosses an edge. */
  halo: string
  link: string
  linkOn: string
  linkOff: string
  font: string
}

/** `#rrggbb` at an opacity. The graph library is handed plain rgba(), which it can always parse. */
function alpha(hex: string, opacity: number): string {
  const n = Number.parseInt(hex.replace('#', ''), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity})`
}

function readPaint(): Paint {
  const types = {} as Record<EntityType, string>
  for (const type of ENTITY_TYPES) types[type] = token(`--type-${type}`)
  const ink = token('--ink')
  const quiet = token('--ink-3')
  return {
    types,
    ink,
    halo: token('--bg'),
    link: alpha(quiet, 0.5),
    linkOn: alpha(token('--ink-2'), 0.9),
    linkOff: alpha(quiet, 0.12),
    font: token('--f-sans'),
  }
}

interface SimNode {
  id: string
  name: string
  type: EntityType
  degree: number
  x?: number
  y?: number
}

interface SimLink {
  id: string
  source: string | SimNode
  target: string | SimNode
  relation: string
  weight: number
}

export interface GraphViewProps {
  graph: Graph
  selectedNodeId: string | null
  selectedEdgeId: string | null
  visibleTypes: Set<EntityType>
  query: string
  isolatedId: string | null
  onSelectNode: (id: string | null) => void
  onSelectEdge: (id: string | null) => void
  onIsolate: (id: string | null) => void
  onMergeNodes?: (a: string, b: string) => void
}

const linkEnd = (end: string | SimNode): string => (typeof end === 'string' ? end : end.id)

/**
 * A merge only fires when the dragged node is visually sitting on top of its
 * target. A generous radius would turn every clumsy drag in a dense cluster
 * into an accidental merge, and an accidental merge silently destroys
 * information — the one failure this app is built to avoid.
 */
const MERGE_OVERLAP = 4

/** Two clicks inside this window on the same node isolate its neighbourhood. */
const DOUBLE_CLICK_MS = 320

/**
 * Past this many visible nodes, only the well-connected ones get a label.
 * Drawing four hundred strings a frame is what turns a 60fps graph into a
 * slideshow, and four hundred overlapping strings are unreadable anyway.
 */
const LABEL_BUDGET = 120

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function GraphView({
  graph,
  selectedNodeId,
  selectedEdgeId,
  visibleTypes,
  query,
  isolatedId,
  onSelectNode,
  onSelectEdge,
  onIsolate,
  onMergeNodes,
}: GraphViewProps) {
  const wrapper = useRef<HTMLDivElement>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the lib ships no ref type
  const engine = useRef<any>(null)
  const [size, setSize] = useState({ width: 800, height: 600 })
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const paint = useThemed(readPaint)

  // Reduced motion is settled once, at mount: a force layout that re-settles
  // mid-session because the OS preference flipped would be its own animation.
  const [stillLayout] = useState(prefersReducedMotion)

  useEffect(() => {
    const el = wrapper.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      setSize({
        width: Math.max(240, entry.contentRect.width),
        height: Math.max(240, entry.contentRect.height),
      })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const visibleIds = useMemo(() => {
    const isolated = isolatedId ? neighbourhood(graph, isolatedId) : null
    const needle = query.trim().toLowerCase()
    const ids = new Set<string>()
    for (const node of graph.nodes) {
      if (!visibleTypes.has(node.type)) continue
      if (isolated && !isolated.has(node.id)) continue
      if (
        needle &&
        !node.name.toLowerCase().includes(needle) &&
        !node.aliases.some((a) => a.toLowerCase().includes(needle))
      ) {
        continue
      }
      ids.add(node.id)
    }
    return ids
  }, [graph, visibleTypes, query, isolatedId])

  // The live simulation nodes, keyed by id and kept across rebuilds — see the
  // note at the top of the file. Held in a ref because their x/y belong to the
  // simulation, not to React.
  const simNodes = useRef(new Map<string, SimNode>())

  const data = useMemo(() => {
    const degree = degrees(graph)
    const nodes: SimNode[] = []

    for (const node of graph.nodes) {
      if (!visibleIds.has(node.id)) continue
      const existing = simNodes.current.get(node.id)
      if (existing) {
        existing.name = node.name
        existing.type = node.type
        existing.degree = degree.get(node.id) ?? 0
        nodes.push(existing)
      } else {
        const fresh: SimNode = {
          id: node.id,
          name: node.name,
          type: node.type,
          degree: degree.get(node.id) ?? 0,
        }
        simNodes.current.set(node.id, fresh)
        nodes.push(fresh)
      }
    }

    // Ids that no longer exist — a merge absorbed them, or a re-extraction
    // replaced the graph. Forget them so the map cannot grow without bound.
    if (simNodes.current.size > graph.nodes.length) {
      const live = new Set(graph.nodes.map((n) => n.id))
      for (const id of simNodes.current.keys()) if (!live.has(id)) simNodes.current.delete(id)
    }

    const links: SimLink[] = graph.edges
      .filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target))
      .map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        relation: e.relation,
        weight: e.weight,
      }))

    return { nodes, links }
  }, [graph, visibleIds])

  const highlighted = useMemo(() => {
    const focus = hoveredId ?? selectedNodeId
    return focus ? neighbourhood(graph, focus) : null
  }, [graph, hoveredId, selectedNodeId])

  const labelEveryone = data.nodes.length <= LABEL_BUDGET

  const radius = useCallback((n: SimNode) => 3 + Math.sqrt(n.degree) * 2.2, [])

  const drawNode = useCallback(
    (node: SimNode, ctx: CanvasRenderingContext2D, scale: number) => {
      const x = node.x ?? 0
      const y = node.y ?? 0
      const r = radius(node)
      const dimmed = highlighted !== null && !highlighted.has(node.id)

      ctx.globalAlpha = dimmed ? 0.15 : 1
      ctx.beginPath()
      ctx.arc(x, y, r, 0, 2 * Math.PI)
      ctx.fillStyle = paint.types[node.type] ?? paint.types.date
      ctx.fill()

      if (node.id === selectedNodeId) {
        // A ring with a gap, so it reads as "selected" on any node colour.
        ctx.beginPath()
        ctx.arc(x, y, r + 3 / scale, 0, 2 * Math.PI)
        ctx.lineWidth = 2 / scale
        ctx.strokeStyle = paint.ink
        ctx.stroke()
      }

      // Labels only once there is room for them; below that they are noise.
      const worthLabelling = labelEveryone || node.degree > 2 || node.id === selectedNodeId
      if (worthLabelling && (scale > 1.1 || node.degree > 2)) {
        const fontSize = Math.max(9, 12 / scale)
        const labelY = y + r + (node.id === selectedNodeId ? 6 : 3) / scale
        ctx.font = `${node.id === selectedNodeId ? 600 : 400} ${fontSize}px ${paint.font}`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        ctx.lineJoin = 'round'
        ctx.lineWidth = 3 / scale
        ctx.strokeStyle = paint.halo
        ctx.strokeText(node.name, x, labelY)
        ctx.fillStyle = paint.ink
        ctx.fillText(node.name, x, labelY)
      }
      ctx.globalAlpha = 1
    },
    [highlighted, labelEveryone, paint, radius, selectedNodeId],
  )

  const drawNodeHitArea = useCallback(
    (node: SimNode, color: string, ctx: CanvasRenderingContext2D) => {
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(node.x ?? 0, node.y ?? 0, radius(node) + 3, 0, 2 * Math.PI)
      ctx.fill()
    },
    [radius],
  )

  const linkColor = useCallback(
    (link: SimLink) => {
      if (link.id === selectedEdgeId) return paint.ink
      if (!highlighted) return paint.link
      const on = highlighted.has(linkEnd(link.source)) && highlighted.has(linkEnd(link.target))
      return on ? paint.linkOn : paint.linkOff
    },
    [highlighted, paint, selectedEdgeId],
  )

  const handleNodeDragEnd = useCallback(
    (dragged: SimNode) => {
      if (!onMergeNodes) return
      let nearest: SimNode | null = null
      let best = Infinity
      for (const other of data.nodes) {
        if (other.id === dragged.id) continue
        const dx = (other.x ?? 0) - (dragged.x ?? 0)
        const dy = (other.y ?? 0) - (dragged.y ?? 0)
        const distance = Math.hypot(dx, dy)
        // The two circles have to actually overlap on screen.
        if (distance < radius(dragged) + radius(other) - MERGE_OVERLAP && distance < best) {
          best = distance
          nearest = other
        }
      }
      // Dropping one node onto another is the merge gesture. It is deliberately
      // an explicit human act: automatic resolution will not merge across entity
      // types, and a person looking at both nodes may decide otherwise. It is
      // also undoable, because on a touch screen a drag is easy to mean loosely.
      if (nearest) onMergeNodes(dragged.id, nearest.id)
    },
    [data.nodes, onMergeNodes, radius],
  )

  const lastClick = useRef<{ id: string; at: number } | null>(null)

  const handleNodeClick = useCallback(
    (node: SimNode) => {
      const now = Date.now()
      const previous = lastClick.current
      lastClick.current = { id: node.id, at: now }

      if (previous && previous.id === node.id && now - previous.at < DOUBLE_CLICK_MS) {
        lastClick.current = null
        onIsolate(isolatedId === node.id ? null : node.id)
        return
      }
      onSelectEdge(null)
      onSelectNode(node.id)
    },
    [isolatedId, onIsolate, onSelectEdge, onSelectNode],
  )

  // A four-hundred-node layout settles far outside the default viewport, so
  // without this the first thing a real document shows you is empty space.
  const fitToView = useCallback(() => {
    engine.current?.zoomToFit?.(stillLayout ? 0 : 400, 48)
  }, [stillLayout])

  // With reduced motion the layout is finished before the canvas has been
  // measured, so the fit on engine stop is made for the placeholder size and
  // nothing ever stops again to correct it: on a phone the graph sat half off
  // the screen, and opening the side panel left it centred on the old width.
  // Fit again once a new size has settled. The wait is deliberate: the graph
  // library takes a new size a moment after React hands it over, and a fit made
  // before that is a fit for the old one. It also turns a dragged window edge
  // into one fit instead of dozens.
  useEffect(() => {
    if (!stillLayout) return
    const timer = window.setTimeout(fitToView, 150)
    return () => window.clearTimeout(timer)
  }, [stillLayout, size, fitToView])

  const empty = data.nodes.length === 0
  const filtered = empty && graph.nodes.length > 0

  return (
    <div ref={wrapper} className="graph-canvas">
      <ForceGraph2D
        ref={engine}
        width={size.width}
        height={size.height}
        graphData={data}
        backgroundColor="transparent"
        nodeId="id"
        nodeLabel={(n: SimNode) => `${n.name} · ${n.type}`}
        linkLabel={(l: SimLink) => `${l.relation} (${l.weight})`}
        nodeCanvasObject={drawNode}
        nodePointerAreaPaint={drawNodeHitArea}
        linkColor={linkColor}
        linkWidth={(l: SimLink) => (l.id === selectedEdgeId ? 2.5 : 0.6 + Math.log2(l.weight + 1))}
        linkDirectionalArrowLength={4}
        linkDirectionalArrowRelPos={0.92}
        // With reduced motion the layout is solved before the first paint and
        // never animates; otherwise it settles on screen, which is the demo.
        // Warmup is synchronous, so a big graph gets fewer ticks — a rougher
        // layout beats freezing the tab for two seconds.
        warmupTicks={stillLayout ? (data.nodes.length > 200 ? 60 : 200) : 0}
        cooldownTicks={stillLayout ? 0 : Math.min(400, 120 + data.nodes.length)}
        onEngineStop={fitToView}
        d3VelocityDecay={0.3}
        onNodeHover={(n: SimNode | null) => setHoveredId(n?.id ?? null)}
        onNodeClick={handleNodeClick}
        onNodeRightClick={(n: SimNode) => onIsolate(isolatedId === n.id ? null : n.id)}
        onLinkClick={(l: SimLink) => {
          onSelectNode(null)
          onSelectEdge(l.id)
        }}
        onBackgroundClick={() => {
          onSelectNode(null)
          onSelectEdge(null)
          onIsolate(null)
        }}
        onNodeDragEnd={handleNodeDragEnd}
      />

      {empty && (
        <p className="graph-empty">
          {filtered
            ? 'Nothing matches the current search and filters.'
            : 'No entities yet. Open a document to build a graph.'}
        </p>
      )}

      {isolatedId && (
        <button type="button" className="isolate-exit" onClick={() => onIsolate(null)}>
          Showing one neighbourhood — show all
        </button>
      )}
    </div>
  )
}
