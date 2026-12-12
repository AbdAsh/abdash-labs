import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ForceGraph2D from 'react-force-graph-2d'
import { token, useThemed } from '@labs/ui'
import { degrees, neighbourhood, type Graph } from '../lib/graph'
import {
  arrange,
  frame,
  hold,
  letGo,
  nameAt,
  nodeRadius,
  sameGround,
  settingFor,
  settleTicks,
  type Ground,
  type Placed,
} from '../lib/layout'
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
 *
 * Where the nodes go, and the view that shows all of them, are worked out in
 * `lib/layout.ts`. This component decides when: the map is fitted to its space
 * when the layout comes to rest and whenever that space changes (the side
 * panel opening, the window being resized), until the visitor zooms or pans.
 * After that the view is theirs, and a button offers to fit it again.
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
  /** Set by the library while the node is dragged, and by `hold` while another is. */
  fx?: number
  fy?: number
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

/** Nothing to lay out yet: what the graph is given until its forces are in place. */
const NO_DATA = { nodes: [], links: [] }

/** How long the view takes to move when the map is fitted to its space. */
const FIT_MS = 400

/** Kept clear at the top of the map while the way out of an isolated neighbourhood is shown there. */
const UNDER_ISOLATE_EXIT = 48

/** A press that travels less than this is a click, however unsteady the hand. */
const DRAG_STARTS_AT = 4

/**
 * The map is fitted when the simulation stops, and at these ticks on the way,
 * so that a layout which takes seconds to settle is not watched through a view
 * made for where it started.
 */
const FIT_ON_THE_WAY = [45, 120, 240]

/** How near the edge of the canvas an entity can be and still count as in view. */
const EDGE = 24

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
  /**
   * The space the layout is made for: the canvas as first measured, and again
   * only when it has changed out of recognition. See `sameGround`.
   */
  const [ground, setGround] = useState<Ground | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const paint = useThemed(readPaint)
  /** The forces are set (see `arrange`); until then the graph is given nothing to lay out. */
  const [arranged, setArranged] = useState(false)
  const isArranged = useRef(false)
  /** The simulation is moving the nodes. The map is fitted when it stops. */
  const running = useRef(false)
  /** How many ticks the simulation has made since it was last started. */
  const ticks = useRef(0)
  /** Which run of the layout this is. Only counted up with reduced motion: see `handed`. */
  const [round, setRound] = useState(0)
  /** An entity is being carried: the rest of the map, held still until it is put down. See `hold`. */
  const carrying = useRef<Placed[] | null>(null)
  /** The visitor has zoomed or panned since the map was last fitted. */
  const [moved, setMoved] = useState(false)
  const movedRef = useRef(false)
  /** A pointer is down on the map: where it went down, and whether it has travelled since. */
  const press = useRef<{ x: number; y: number; dragged: boolean } | null>(null)
  const lastWheel = useRef(0)

  // Reduced motion is settled once, at mount: a force layout that re-settles
  // mid-session because the OS preference flipped would be its own animation.
  const [stillLayout] = useState(prefersReducedMotion)

  useEffect(() => {
    const el = wrapper.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const next = {
        width: Math.max(240, entry.contentRect.width),
        height: Math.max(240, entry.contentRect.height),
      }
      setSize(next)
      setGround((made) => (made && sameGround(made, next) ? made : next))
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

  // The library builds its simulation with forces tuned for bare dots. They are
  // replaced before the first layout, which is why the graph is handed nothing
  // until this has run, and set again when what they go by changes: the graph
  // has grown past the point where every entity can be named, or the canvas is
  // a different shape altogether.
  const setting = ground ? settingFor(data.nodes.length, ground) : null
  const density = setting?.density ?? 'named'
  const shape = setting?.shape
  const room = setting?.room

  useEffect(() => {
    const graph = engine.current
    if (!graph || shape === undefined || room === undefined) return
    arrange(graph, { density, shape, room })
    if (!isArranged.current) {
      isArranged.current = true
      setArranged(true)
    } else if (stillLayout) {
      // Nothing ticks with reduced motion, so warming the simulation up again
      // would change nothing. The layout is run again from the start instead.
      setRound((n) => n + 1)
    } else {
      running.current = true
      ticks.current = 0
      graph.d3ReheatSimulation?.()
    }
  }, [density, shape, room, stillLayout])

  // What the library is handed. It lays a graph out when it is given a new
  // object, which is how the layout is run again with reduced motion, where it
  // is worked out before the first paint and never animated.
  const handed = useMemo(() => ({ nodes: data.nodes, links: data.links, round }), [data, round])

  // New data starts the simulation again.
  useEffect(() => {
    if (!arranged) return
    running.current = true
    ticks.current = 0
  }, [arranged, handed])

  // A canvas of another shape altogether gets a layout of its own (see
  // `ground`), and the view the visitor had made of the old one shows nothing
  // in particular of the new.
  const groundBefore = useRef(ground)
  useEffect(() => {
    if (groundBefore.current !== null && groundBefore.current !== ground) {
      movedRef.current = false
      setMoved(false)
    }
    groundBefore.current = ground
  }, [ground])

  // A different document is a different map, and the view the visitor had of
  // the last one says nothing about this one. A graph that is growing is the
  // same map: some of what was shown is still there.
  const shownBefore = useRef(new Set<string>())
  useEffect(() => {
    const before = shownBefore.current
    const another = data.nodes.length > 0 && !data.nodes.some((n) => before.has(n.id))
    shownBefore.current = new Set(data.nodes.map((n) => n.id))
    if (another) {
      movedRef.current = false
      setMoved(false)
    }
  }, [data])

  const radius = useCallback((n: SimNode) => nodeRadius(n.degree), [])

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

      // Names only where there is room for them; elsewhere they are noise. A
      // name is part of the map and is sized with it, which is what lets the
      // layout leave it exactly the room it takes. See `nameAt`.
      const fontSize = nameAt(scale, density, node, node.id === selectedNodeId)
      if (fontSize !== null) {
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
    [density, highlighted, paint, radius, selectedNodeId],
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

  // While one entity is carried the rest stand still, so that the one it is
  // carried to is still there when it arrives.
  const handleNodeDrag = useCallback(
    (dragged: SimNode) => {
      if (!carrying.current) carrying.current = hold(data.nodes, dragged)
    },
    [data.nodes],
  )

  const handleNodeDragEnd = useCallback(
    (dragged: SimNode) => {
      letGo(carrying.current ?? [])
      carrying.current = null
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

  // Fits the map to the space it has. A four-hundred-node layout settles far
  // outside the default viewport, so without this the first thing a real
  // document shows you is empty space.
  const fit = useCallback(() => {
    const graph = engine.current
    const view = frame(data.nodes, size, density, isolatedId ? { top: UNDER_ISOLATE_EXIT } : {})
    if (!graph || !view) return
    const ms = stillLayout ? 0 : FIT_MS
    movedRef.current = false
    setMoved(false)
    graph.centerAt(view.x, view.y, ms)
    graph.zoom(view.zoom, ms)
  }, [data.nodes, density, isolatedId, size, stillLayout])

  // The library reports every change of zoom and does not say whose it was:
  // the visitor's, a fit, or its own adjustment when the canvas changes size
  // (which it makes while rendering, where setting state is not allowed). So the
  // visitor's hand is watched directly. A change of zoom is theirs when it comes
  // while they are dragging on the map or just after they turned the wheel over
  // it, and from then on so is the view.
  useEffect(() => {
    const release = () => {
      press.current = null
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [])
  const notePress = useCallback((event: { clientX: number; clientY: number }) => {
    press.current = { x: event.clientX, y: event.clientY, dragged: false }
  }, [])
  const noteTravel = useCallback((event: { clientX: number; clientY: number }) => {
    const held = press.current
    if (held && Math.hypot(event.clientX - held.x, event.clientY - held.y) > DRAG_STARTS_AT) held.dragged = true
  }, [])
  const noteWheel = useCallback(() => {
    lastWheel.current = performance.now()
  }, [])
  const handleZoom = useCallback(() => {
    // Carrying an entity is not moving the view.
    if (movedRef.current || carrying.current) return
    const theirs = press.current?.dragged === true || performance.now() - lastWheel.current < 250
    if (!theirs) return
    movedRef.current = true
    // Not set here and now: the library can report a zoom while it renders.
    queueMicrotask(() => setMoved(movedRef.current))
  }, [])

  // A different search, filter or neighbourhood is a different map, and the
  // view the visitor had of the last one says nothing about this one.
  useEffect(() => {
    movedRef.current = false
    setMoved(false)
  }, [visibleTypes, query, isolatedId])

  const handleEngineStop = useCallback(() => {
    running.current = false
    // With reduced motion the engine stops on every frame of a drag.
    if (!movedRef.current && !carrying.current) fit()
  }, [fit])

  const handleEngineTick = useCallback(() => {
    ticks.current += 1
    if (FIT_ON_THE_WAY.includes(ticks.current) && !movedRef.current && !carrying.current) fit()
  }, [fit])

  // The space changed: the side panel opened or closed, the window was resized,
  // or the canvas has only now been measured. The map is fitted again, once the
  // new size has settled, which turns a dragged window edge into one fit
  // instead of dozens. A visitor who has moved the map keeps their view, and
  // only has the entity they selected brought back if it was in view and the
  // change hid it.
  const afterResize = useRef((_from: Ground) => {})
  useEffect(() => {
    afterResize.current = (from) => {
      const graph = engine.current
      if (!graph) return
      if (!movedRef.current) {
        // While the simulation runs there is nothing to do: it fits the map
        // itself, on the way and when it stops.
        if (!running.current) fit()
        return
      }
      const selected = selectedNodeId ? simNodes.current.get(selectedNodeId) : undefined
      if (selected?.x === undefined || selected.y === undefined) return
      // Where the entity is from the middle of the canvas, which is the one
      // point the library keeps still when the canvas changes size.
      const middle = graph.centerAt?.() as { x: number; y: number } | undefined
      const zoom = graph.zoom?.() as number | undefined
      if (!middle || !zoom) return
      const across = Math.abs(selected.x - middle.x) * zoom
      const down = Math.abs(selected.y - middle.y) * zoom
      const wasInView = across <= from.width / 2 - EDGE && down <= from.height / 2 - EDGE
      const isInView = across <= size.width / 2 - EDGE && down <= size.height / 2 - EDGE
      if (wasInView && !isInView) graph.centerAt(selected.x, selected.y, stillLayout ? 0 : FIT_MS)
    }
  })
  /** The size the canvas had before the change that is being waited out. */
  const sizeBefore = useRef<Ground | null>(null)
  const sizeNow = useRef(size)
  useEffect(() => {
    if (sizeBefore.current === null) sizeBefore.current = sizeNow.current
    sizeNow.current = size
    // Whatever is current when the wait is over is what runs, so nothing else
    // that changes in the meantime can call the fit off.
    const timer = window.setTimeout(() => {
      const from = sizeBefore.current ?? size
      sizeBefore.current = null
      afterResize.current(from)
    }, 150)
    return () => window.clearTimeout(timer)
  }, [size])

  const empty = data.nodes.length === 0
  const filtered = empty && graph.nodes.length > 0

  return (
    <div
      ref={wrapper}
      className="graph-canvas"
      onPointerDownCapture={notePress}
      onPointerMoveCapture={noteTravel}
      onWheelCapture={noteWheel}
    >
      <ForceGraph2D
        ref={engine}
        width={size.width}
        height={size.height}
        graphData={arranged ? handed : NO_DATA}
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
        warmupTicks={stillLayout ? (data.nodes.length > 200 ? 60 : settleTicks(data.nodes.length)) : 0}
        cooldownTicks={stillLayout ? 0 : settleTicks(data.nodes.length)}
        // Ticks are what count. The library also stops after fifteen seconds
        // by the clock, which in a tab that was in the background is before
        // the layout has been run at all.
        cooldownTime={Number.POSITIVE_INFINITY}
        onEngineStop={handleEngineStop}
        onEngineTick={handleEngineTick}
        onZoom={handleZoom}
        maxZoom={8}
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
        onNodeDrag={handleNodeDrag}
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

      {moved && !empty && (
        <button type="button" className="graph-fit" onClick={fit}>
          Fit to view
        </button>
      )}
    </div>
  )
}
