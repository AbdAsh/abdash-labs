import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import ForceGraph2D from 'react-force-graph-2d'
import { token, useThemed } from '@labs/ui'
import { degrees, neighbourhood, type Graph } from '../lib/graph'
import {
  arrange,
  between,
  clearOfDots,
  dotAt,
  frame,
  hold,
  letGo,
  nameAt,
  nameBox,
  nameTop,
  nodeRadius,
  sameGround,
  sameView,
  settingFor,
  settleTicks,
  type Box,
  type Ground,
  type Placed,
  type View,
} from '../lib/layout'
import { isVisitors, secondClickOn, watchPresses, type Click, type PressWatch } from '../lib/press'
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
 *
 * The library also decides what a press is on, and whether it was a click. It
 * is strict about both in ways a hand is not, and each is answered here: a
 * press that barely moves is still a click (`lib/press.ts`), an entity's name
 * takes a press as its dot does, a press is judged by the picture as it is
 * and not as it was a moment ago, and the second click of a double click
 * belongs to the entity the first one was on. It also takes any change of
 * view while a pointer is down for a drag, so the map is never fitted under a
 * press (see `fit`).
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

/** Nothing to lay out yet: what the graph is given until its forces are in place. */
const NO_DATA = { nodes: [], links: [] }

/** How long the view takes to move when the map is fitted to its space. */
const FIT_MS = 400

/** Kept clear at the top of the map while the way out of an isolated neighbourhood is shown there. */
const UNDER_ISOLATE_EXIT = 48

/** How much larger than it is drawn an entity's dot is to a press, in graph units. */
const DOT_PRESS_MARGIN = 3

/** How far an entity has to have gone from where it was clicked, in pixels, to have moved from under the pointer. */
const MOVED_FROM_UNDER = 4

/** The type an entity's name is set in: heavier for the selected one. */
const nameFont = (family: string, size: number, selected: boolean): string =>
  `${selected ? 600 : 400} ${size}px ${family}`

/**
 * Fills boxes given in the units the canvas is drawing in, each on whole
 * pixels. See `clearOfDots` for why that matters on the picture presses are
 * looked up in.
 */
function fillOnPixels(ctx: CanvasRenderingContext2D, boxes: readonly Box[]): void {
  const to = ctx.getTransform()
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  for (const box of boxes) {
    const left = Math.round(to.a * box.left + to.e)
    const top = Math.round(to.d * box.top + to.f)
    const right = Math.round(to.a * (box.left + box.width) + to.e)
    const bottom = Math.round(to.d * (box.top + box.height) + to.f)
    ctx.fillRect(left, top, right - left, bottom - top)
  }
  ctx.restore()
}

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
  /** The presses on the map: whether one is in progress, and whether it has travelled. See `lib/press.ts`. */
  const presses = useRef<PressWatch | null>(null)
  /** How many presses there have been. See `paintHitArea`. */
  const [pressed, setPressed] = useState(0)
  /** The press in progress began on an entity's dot, so it can carry the entity. See `dotAt`. */
  const [onDot, setOnDot] = useState(true)
  /** The frame a fit that is under way is waiting for. */
  const fitFrame = useRef<number | null>(null)
  /** A fit was put off or stopped part of the way by a press, and is owed when the pointer is let go. */
  const fitOwed = useRef(false)
  /** When the wheel was last turned over the map, and null until it has been. */
  const lastWheel = useRef<number | null>(null)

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
      const selected = node.id === selectedNodeId
      const fontSize = nameAt(scale, density, node, selected)
      if (fontSize !== null) {
        const labelY = nameTop(node, scale, selected)
        ctx.font = nameFont(paint.font, fontSize, selected)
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

  // What a press on the map is a press on. The library keeps a second, unseen
  // picture for that, in which each entity is painted in a colour of its own,
  // and looks up the colour under the pointer.
  const drawNodeHitArea = useCallback(
    (node: SimNode, color: string, ctx: CanvasRenderingContext2D, scale: number) => {
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(node.x ?? 0, node.y ?? 0, radius(node) + DOT_PRESS_MARGIN, 0, 2 * Math.PI)
      ctx.fill()

      // An entity is its dot and its name, and the name is the larger and the
      // more readable of the two: it takes a press as the dot does. It gives
      // way where another entity's dot is, which is always that entity's own.
      //
      // The name goes on after the dot, and that order matters. The dot's
      // edge is soft, and a soft edge over the same colour does not come out
      // as that colour: it is a shade off, which is no entity's. Painted last
      // and on whole pixels, the name's box covers the part of that edge that
      // lies inside it. The other way round left a line under every dot on
      // which a press landed on nothing.
      const selected = node.id === selectedNodeId
      const fontSize = nameAt(scale, density, node, selected)
      if (fontSize !== null) {
        ctx.font = nameFont(paint.font, fontSize, selected)
        const box = nameBox(node, fontSize, ctx.measureText(node.name).width, scale, selected)
        fillOnPixels(ctx, clearOfDots(box, data.nodes, node, DOT_PRESS_MARGIN))
      }
    },
    [data.nodes, density, paint.font, radius, selectedNodeId],
  )

  // The library repaints that picture at most every 800 ms, so after the map
  // has moved (a fit, a zoom, the layout settling) a press can be judged by
  // where things were and land on nothing. It brings the picture up to date at
  // once when it is handed a new painter for it, so it is handed one at every
  // press, before the press is looked up.
  const paintHitArea = useMemo(
    () => Object.assign((...args: Parameters<typeof drawNodeHitArea>) => drawNodeHitArea(...args), { pressed }),
    [drawNodeHitArea, pressed],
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

  /**
   * The last click on an entity, and where on the screen the entity was at the
   * time. `spent` once a second click has followed it: see `isSecondClick`.
   */
  const lastClick = useRef<(Click & { entityAt: { x: number; y: number } | null; spent?: true }) | null>(null)

  /** Where an entity is on the screen now, or null when it is not on the map. */
  const onScreen = useCallback((id: string): { x: number; y: number } | null => {
    const node = simNodes.current.get(id)
    const graph = engine.current
    const canvas = wrapper.current?.querySelector('canvas')?.getBoundingClientRect()
    if (!graph || !canvas || node?.x === undefined || node.y === undefined) return null
    const at = graph.graph2ScreenCoords(node.x, node.y) as { x: number; y: number }
    return { x: canvas.left + at.x, y: canvas.top + at.y }
  }, [])

  // A double click on an entity shows its neighbourhood alone, and a second
  // one shows everything again. This says whether a click was the second of
  // the two, and acts on it if so. `on` is the entity the click is on, if it
  // is on one, and `gone` says the entity's place on the map has since been
  // covered. See `secondClickOn` for why the second click is not always on
  // the entity the first was on.
  const isSecondClick = useCallback(
    (event: MouseEvent, on: string | null, gone = false): boolean => {
      const first = lastClick.current
      const was = first?.entityAt
      const is = first ? onScreen(first.id) : null
      const moved = gone || !was || !is || Math.hypot(is.x - was.x, is.y - was.y) > MOVED_FROM_UNDER
      const at = performance.now()
      const id = secondClickOn(first, { at, x: event.clientX, y: event.clientY }, on, moved)
      if (id === null || !first) return false
      // A third click in the same place straight after the two is one too
      // many. It is nobody's: the map has just been drawn again around one
      // neighbourhood, and whatever the click fell on now was not aimed at.
      if (first.spent) return true
      lastClick.current = { ...first, at, entityAt: null, spent: true }
      onIsolate(isolatedId === id ? null : id)
      return true
    },
    [isolatedId, onIsolate, onScreen],
  )

  const handleNodeClick = useCallback(
    (node: SimNode, event: MouseEvent) => {
      if (isSecondClick(event, node.id)) return
      lastClick.current = {
        id: node.id,
        at: performance.now(),
        x: event.clientX,
        y: event.clientY,
        entityAt: onScreen(node.id),
      }
      onSelectEdge(null)
      onSelectNode(node.id)
    },
    [isSecondClick, onScreen, onSelectEdge, onSelectNode],
  )

  const handleLinkClick = useCallback(
    (link: SimLink, event: MouseEvent) => {
      if (isSecondClick(event, null)) return
      onSelectNode(null)
      onSelectEdge(link.id)
    },
    [isSecondClick, onSelectEdge, onSelectNode],
  )

  const handleBackgroundClick = useCallback(
    (event: MouseEvent) => {
      if (isSecondClick(event, null)) return
      onSelectNode(null)
      onSelectEdge(null)
      onIsolate(null)
    },
    [isSecondClick, onIsolate, onSelectEdge, onSelectNode],
  )

  // The second click of a double click can land off the map altogether: the
  // panel the first click opened is where the entity was, and the click would
  // press whatever control of the panel happens to be under it. It is the
  // entity's all the same, so it is taken here, before the panel hears of it.
  // Only where the panel has covered the place the first click was made: a
  // click on a panel that was already open beside the entity is the panel's.
  useEffect(() => {
    const takeSecondClick = (event: MouseEvent) => {
      const map = wrapper.current
      const first = lastClick.current
      if (!map || !first || map.contains(event.target as Node | null)) return
      const covered = !map.contains(document.elementFromPoint(first.x, first.y))
      if (!covered || !isSecondClick(event, null, true)) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('click', takeSecondClick, true)
    return () => window.removeEventListener('click', takeSecondClick, true)
  }, [isSecondClick])

  const stopFit = useCallback(() => {
    if (fitFrame.current !== null) cancelAnimationFrame(fitFrame.current)
    fitFrame.current = null
  }, [])
  useEffect(() => stopFit, [stopFit])

  // Fits the map to the space it has. A four-hundred-node layout settles far
  // outside the default viewport, so without this the first thing a real
  // document shows you is empty space.
  //
  // The view is moved here (`glide`), a frame at a time, and not by the
  // library's own animation, because the library takes any change of view while a pointer is
  // down for that pointer dragging the map, and a drag is never a click: a
  // press on empty space or on a relation during a fit did nothing at all, and
  // a pan begun during one was undone by it. Its animation cannot be stopped
  // once started. This one stops the moment a pointer goes down, does not
  // start while one is down, and is finished when the pointer is let go. And
  // when the map is already where the fit would put it, which is often, the
  // view is not touched: half a second of moving it nowhere was half a second
  // of lost presses, on a map that was standing still.
  const glide = useCallback(
    (to: View) => {
      const graph = engine.current
      if (!graph) return
      stopFit()
      const show = (view: View) => {
        graph.centerAt(view.x, view.y)
        graph.zoom(view.zoom)
      }
      const middle = graph.centerAt() as { x: number; y: number } | null
      const zoom = graph.zoom() as number | null
      const from: View | null = middle && zoom ? { zoom, x: middle.x, y: middle.y } : null
      if (from && sameView(from, to)) return
      if (!from || stillLayout) {
        show(to)
        return
      }
      const started = performance.now()
      const step = (now: number) => {
        const t = (now - started) / FIT_MS
        show(between(from, to, t))
        fitFrame.current = t < 1 ? requestAnimationFrame(step) : null
      }
      fitFrame.current = requestAnimationFrame(step)
    },
    [stillLayout, stopFit],
  )

  const fit = useCallback(() => {
    const to = frame(data.nodes, size, density, isolatedId ? { top: UNDER_ISOLATE_EXIT } : {})
    if (!engine.current || !to) return
    if (presses.current?.press) {
      fitOwed.current = true
      return
    }
    movedRef.current = false
    setMoved(false)
    glide(to)
  }, [data.nodes, density, glide, isolatedId, size])

  /** The fit and the entities as they are now, for what outlives a render: a press can begin under one and end under another. */
  const latestFit = useRef(fit)
  const shown = useRef(data.nodes)
  useEffect(() => {
    latestFit.current = fit
    shown.current = data.nodes
  })

  // Presses on the map are watched from the start, so that one which barely
  // moves is still a click (see `lib/press.ts`), and so that each is judged by
  // the picture as it is (see `paintHitArea`): the count is taken, and the map
  // drawn again with it, before the press goes any further.
  useEffect(() => {
    const map = wrapper.current
    if (!map) return
    const watch = watchPresses(
      map,
      window,
      (press) => {
        // The map does not move under a press. See `fit`.
        if (fitFrame.current !== null) {
          stopFit()
          fitOwed.current = true
        }
        // Whether this press can pick an entity up is settled now, before the
        // library is asked what it is on: only if it began on a dot.
        const graph = engine.current
        const canvas = map.querySelector('canvas')?.getBoundingClientRect()
        const where = canvas && graph?.screen2GraphCoords?.(press.x - canvas.left, press.y - canvas.top)
        const dot = !where || dotAt(where, shown.current, DOT_PRESS_MARGIN) !== undefined
        flushSync(() => {
          setPressed((n) => n + 1)
          setOnDot(dot)
        })
      },
      () => {
        if (!fitOwed.current) return
        fitOwed.current = false
        // On the next frame, by when the library has dealt with the press: it
        // decides what was clicked on the frame after the pointer is let go.
        requestAnimationFrame(() => {
          if (!movedRef.current && !carrying.current) latestFit.current()
        })
      },
    )
    presses.current = watch
    return () => {
      watch.stop()
      presses.current = null
    }
  }, [stopFit])

  // The library reports every change of zoom and does not say whose it was:
  // the visitor's, a fit, or its own adjustment when the canvas changes size
  // (which it makes while rendering, where setting state is not allowed). So the
  // visitor's hand is watched directly. A change of zoom is theirs when it comes
  // while they are dragging on the map or just after they turned the wheel over
  // it, and from then on so is the view.
  const noteWheel = useCallback(
    (event: { deltaY: number }) => {
      // A sideways turn changes nothing on the map, and is nothing to it.
      if (event.deltaY === 0) return
      lastWheel.current = performance.now()
      // The wheel is the visitor taking the view over: a fit under way gives it up.
      stopFit()
      fitOwed.current = false
    },
    [stopFit],
  )
  const handleZoom = useCallback(() => {
    // Carrying an entity is not moving the view.
    if (movedRef.current || carrying.current) return
    if (!isVisitors(presses.current?.press ?? null, lastWheel.current, performance.now())) return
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
      // Not under a press: see `fit`.
      if (wasInView && !isInView && !presses.current?.press) glide({ zoom, x: selected.x, y: selected.y })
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
    <div ref={wrapper} className="graph-canvas" onWheelCapture={noteWheel}>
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
        nodePointerAreaPaint={paintHitArea}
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
        onLinkClick={handleLinkClick}
        onBackgroundClick={handleBackgroundClick}
        enableNodeDrag={onDot}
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
