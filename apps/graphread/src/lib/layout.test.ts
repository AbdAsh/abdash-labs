import { describe, it, expect } from 'vitest'
// The engine react-force-graph runs its simulation on. See d3-force-3d.d.ts.
import { forceCenter, forceLink, forceManyBody, forceSimulation } from 'd3-force-3d'
import demo from '../demo/demo-graph.json'
import {
  NAMES_FROM,
  NAME_FONT,
  arrange,
  between,
  clearOfDots,
  dotAt,
  dotsOn,
  frame,
  hold,
  labelBox,
  letGo,
  nameAt,
  nameBox,
  nameWidth,
  nodeRadius,
  sameGround,
  sameView,
  settingFor,
  settleTicks,
  type ForceHost,
  type Ground,
  type Placed,
  type Setting,
  without,
  type Box,
} from './layout'

/* ════════════════════════════════════════════════════════════════════════
   The map is drawn by a library, on a canvas, and neither runs here. What
   runs here is the part that decides where things go: the same simulation the
   library builds (force-graph's three forces, two dimensions, the velocity
   decay GraphView passes), configured by the same `arrange` the component
   calls, and run for exactly as many ticks as the component runs it
   (`settleTicks`), so that what is measured is the layout a visitor is left
   looking at when the engine stops.

   The saved example is the first fixture because it is what every visitor
   sees first, and because it has the shape that went wrong: one connected
   group of twelve, and six dates nothing is related to. The others are the
   sizes and shapes real documents come to: dozens of entities, and one entity
   that most of the rest are related to.
   ═══════════════════════════════════════════════════════════════════════ */

interface PlainGraph {
  nodes: Array<{ id: string; name: string }>
  edges: Array<{ source: string; target: string }>
}

/** The map's space on a laptop, the same with the side panel open, and on a phone. */
const DESKTOP: Ground = { width: 1440, height: 598 }
const BESIDE_PANEL: Ground = { width: 1056, height: 598 }
const PHONE: Ground = { width: 390, height: 523 }

const SAVED_EXAMPLE = demo as unknown as PlainGraph

const WORDS = [
  'Helix', 'Orbit', 'Rotterdam', 'genomics', 'Delft', 'University', 'Technology', 'Marcus', 'Webb', 'Priya',
  'Raman', 'Labs', 'regulators', 'Biosciences', 'March', 'units', 'Sarah', 'Chen', 'the', 'of',
]

/** A graph the size of a real document's: names of one to three words, a few well-connected entities, some loose ones. */
function crowd(size: number): PlainGraph {
  let seed = 7
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const word = () => WORDS[Math.floor(next() * WORDS.length)]
  const nodes = Array.from({ length: size }, (_, i) => ({
    id: `n${i}`,
    name: `${Array.from({ length: 1 + Math.floor(next() * 3) }, word).join(' ')} ${i}`,
  }))
  const edges: PlainGraph['edges'] = []
  for (let i = 1; i < size; i++) {
    if (next() >= 0.85) continue
    const target = next() < 0.5 ? Math.floor(next() * Math.min(12, i)) : Math.floor(next() * i)
    edges.push({ source: `n${i}`, target: `n${target}` })
  }
  return { nodes, edges }
}

/** One entity that all the others are related to, which is what most documents are about. */
function star(size: number, names: 'long' | 'short'): PlainGraph {
  return {
    nodes: Array.from({ length: size }, (_, i) => ({
      id: `n${i}`,
      name: names === 'long' ? `Delft University of Technology campus ${i}` : `Leaf ${i}`,
    })),
    edges: Array.from({ length: size - 1 }, (_, i) => ({ source: 'n0', target: `n${i + 1}` })),
  }
}

/** The simulation the library builds for a graph, set up for `ground`, or left at the library's own settings. */
function simulate(graph: PlainGraph, ground: Ground | null, override: Partial<Setting> = {}) {
  const degree = new Map<string, number>()
  for (const edge of graph.edges) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1)
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1)
  }
  const nodes: Placed[] = graph.nodes.map((n) => ({ id: n.id, name: n.name, degree: degree.get(n.id) ?? 0 }))
  const links = graph.edges.map((e) => ({ source: e.source, target: e.target }))

  const simulation = forceSimulation(nodes, 2)
    .force('link', forceLink(links).id((n: Placed) => n.id))
    .force('charge', forceManyBody())
    .force('center', forceCenter())
    .velocityDecay(0.3)
    .stop()

  if (ground) {
    const host: ForceHost = {
      d3Force: (name: string, force?: unknown) =>
        force === undefined ? simulation.force(name) : simulation.force(name, force),
    }
    arrange(host, { ...settingFor(nodes.length, ground), ...override })
  }
  return { nodes, simulation }
}

/** The layout as the engine leaves it: run for as long as the component runs it, and no longer. */
function settle(graph: PlainGraph, ground: Ground | null, override: Partial<Setting> = {}): Placed[] {
  const { nodes, simulation } = simulate(graph, ground, override)
  for (let i = 0; i < settleTicks(nodes.length); i++) simulation.tick()
  return nodes
}

const span = (nodes: Placed[]) => {
  const xs = nodes.map((n) => n.x ?? 0)
  const ys = nodes.map((n) => n.y ?? 0)
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
}

/** The map as it is drawn: the entities with their names. */
const drawn = (nodes: Placed[]) => {
  const left = Math.min(...nodes.map((n) => (n.x ?? 0) - labelBox(n).halfWidth))
  const right = Math.max(...nodes.map((n) => (n.x ?? 0) + labelBox(n).halfWidth))
  const top = Math.min(...nodes.map((n) => (n.y ?? 0) - labelBox(n).above))
  const bottom = Math.max(...nodes.map((n) => (n.y ?? 0) + labelBox(n).below))
  return { width: right - left, height: bottom - top }
}

/** How much of the picture the related entities get once everything is fitted in view. */
function shareOfTheView(nodes: Placed[]): number {
  const all = span(nodes)
  const related = span(nodes.filter((n) => n.degree > 0))
  return (related.width * related.height) / (all.width * all.height)
}

/** Pairs of nodes whose circles or names would be drawn over each other. */
function overlaps(nodes: Placed[]): string[] {
  const hits: string[] = []
  nodes.forEach((a, i) => {
    for (const b of nodes.slice(i + 1)) {
      // Whichever is higher on the page has its name between the two.
      const [upper, lower] = (a.y ?? 0) <= (b.y ?? 0) ? [a, b] : [b, a]
      const dx = Math.abs((a.x ?? 0) - (b.x ?? 0))
      const dy = (lower.y ?? 0) - (upper.y ?? 0)
      const tooClose =
        dx < labelBox(a).halfWidth + labelBox(b).halfWidth && dy < labelBox(upper).below + labelBox(lower).above
      if (tooClose) hits.push(`${a.name} / ${b.name}`)
    }
  })
  return hits
}

/** Where each node and its name land on a canvas, in pixels, under the view `frame` chose. */
function onCanvas(nodes: Placed[], canvas: Ground) {
  const view = frame(nodes, canvas, settingFor(nodes.length, canvas).density)!
  return {
    view,
    boxes: nodes.map((n) => {
      const box = labelBox(n)
      const x = canvas.width / 2 + ((n.x ?? 0) - view.x) * view.zoom
      const y = canvas.height / 2 + ((n.y ?? 0) - view.y) * view.zoom
      return {
        name: n.name,
        left: x - box.halfWidth * view.zoom,
        right: x + box.halfWidth * view.zoom,
        top: y - box.above * view.zoom,
        bottom: y + box.below * view.zoom,
      }
    }),
  }
}

describe('the layout of the entity map', () => {
  it('keeps entities nothing is related to in the picture, not at its edges', () => {
    // Measured before `arrange` existed: the twelve related entities got 5% of
    // the fitted view, because six unrelated dates had drifted far enough to
    // set the zoom. On a 1440-wide canvas that was 87 by 180 pixels.
    const nodes = settle(SAVED_EXAMPLE, DESKTOP)
    expect(shareOfTheView(nodes)).toBeGreaterThan(0.3)

    // And none of them is out on its own: each is within twice the reach of
    // the related entities from their middle, where before it was six times.
    const related = nodes.filter((n) => n.degree > 0)
    const middleX = related.reduce((sum, n) => sum + (n.x ?? 0), 0) / related.length
    const middleY = related.reduce((sum, n) => sum + (n.y ?? 0), 0) / related.length
    const fromMiddle = (n: Placed) => Math.hypot((n.x ?? 0) - middleX, (n.y ?? 0) - middleY)
    const reach = Math.max(...related.map(fromMiddle))
    for (const loner of nodes.filter((n) => n.degree === 0)) {
      expect(fromMiddle(loner), loner.name).toBeLessThan(reach * 2)
    }
  })

  it.each([
    ['the saved example on a laptop', SAVED_EXAMPLE, DESKTOP],
    ['the saved example beside the open panel', SAVED_EXAMPLE, BESIDE_PANEL],
    ['the saved example on a phone', SAVED_EXAMPLE, PHONE],
    ['forty entities on a laptop', crowd(40), DESKTOP],
    ['sixty entities on a laptop', crowd(60), DESKTOP],
    ['a hundred and twenty entities on a laptop', crowd(120), DESKTOP],
    ['thirty entities on a phone', crowd(30), PHONE],
    ['thirty long names around one entity, on a laptop', star(30, 'long'), DESKTOP],
    ['sixty long names around one entity, on a laptop', star(60, 'long'), DESKTOP],
    ['a hundred and twenty entities around one, on a laptop', star(120, 'short'), DESKTOP],
    ['thirty long names around one entity, on a phone', star(30, 'long'), PHONE],
  ])('has every name clear of every other when the engine stops: %s', (_what, graph, ground) => {
    expect(overlaps(settle(graph, ground))).toEqual([])
  })

  it('keeps related entities within reach of each other, and not on top of each other', () => {
    const nodes = settle(SAVED_EXAMPLE, DESKTOP)
    const at = new Map(nodes.map((n) => [n.id, n]))
    for (const edge of SAVED_EXAMPLE.edges) {
      const a = at.get(edge.source)!
      const b = at.get(edge.target)!
      const length = Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0))
      expect(length, `${a.name} to ${b.name}`).toBeGreaterThan(nodeRadius(a.degree) + nodeRadius(b.degree) + 12)
      expect(length, `${a.name} to ${b.name}`).toBeLessThan(320)
    }
  })

  it('takes the shape of the space it is drawn in', () => {
    // The names are wide and low. Left to itself the layout comes out about
    // square, which on a laptop used the middle third of the canvas and on a
    // phone was fitted at a zoom where no name could be read.
    const wide = drawn(settle(SAVED_EXAMPLE, DESKTOP))
    const tall = drawn(settle(SAVED_EXAMPLE, PHONE))

    expect(wide.width / wide.height).toBeGreaterThan(1.5)
    expect(tall.height / tall.width).toBeGreaterThan(1.05)
  })

  it('spreads a crowd of names across a wide canvas, and does not stack it into a column', () => {
    // Moving two overlapping names apart the shorter distance is nearly
    // always moving one down. Thirty names around one entity came out as a
    // column a thousand units high, fitted at half size with no name drawn.
    for (const graph of [star(30, 'long'), crowd(60)]) {
      const nodes = settle(graph, DESKTOP)
      const map = drawn(nodes)
      expect(map.width / map.height).toBeGreaterThan(1.5)
      expect(onCanvas(nodes, DESKTOP).view.zoom).toBeGreaterThan(NAMES_FROM)
    }
  })

  it('is drawn in on a small screen, so that names are still a readable size when all of it is in view', () => {
    // Fitted on the phone at the laptop's spacing they came out at 8 pixels.
    const { view } = onCanvas(settle(SAVED_EXAMPLE, PHONE), PHONE)
    expect(NAME_FONT * view.zoom).toBeGreaterThan(10.5)
  })

  it('comes out the same every time', () => {
    const place = (nodes: Placed[]) => nodes.map((n) => `${n.id}:${n.x?.toFixed(3)},${n.y?.toFixed(3)}`)
    expect(place(settle(SAVED_EXAMPLE, DESKTOP))).toEqual(place(settle(SAVED_EXAMPLE, DESKTOP)))
  })

  it('does not make a tangle of one where the library’s own settings did not', () => {
    // A guard on the measurement itself: without `arrange` the same graph must
    // fail the first two tests, or they are not testing what they say.
    const untouched = settle(SAVED_EXAMPLE, null)
    expect(shareOfTheView(untouched)).toBeLessThan(0.15)
    expect(overlaps(untouched).length).toBeGreaterThan(5)
  })

  it('lays out a graph of four hundred entities without giving each name its own room', () => {
    // Past the label budget only well-connected entities are named, and a box
    // for every name would push a real document's graph off any screen.
    const graph: PlainGraph = {
      nodes: Array.from({ length: 400 }, (_, i) => ({ id: `n${i}`, name: `Entity number ${i}` })),
      edges: Array.from({ length: 520 }, (_, i) => ({ source: `n${i % 400}`, target: `n${(i * 7 + 3) % 400}` })).filter(
        (e) => e.source !== e.target,
      ),
    }

    const placed = settle(graph, DESKTOP)
    const withRoomForEveryName = settle(graph, DESKTOP, { density: 'named' })

    expect(placed.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true)
    const compact = span(placed)
    const roomy = span(withRoomForEveryName)
    expect(compact.width * compact.height).toBeLessThan(roomy.width * roomy.height * 0.6)
  })
})

describe('carrying one entity to another', () => {
  // Dropping an entity on another merges the two, and GraphView asks for the
  // circles to overlap by four units when it is let go. This is the gesture as
  // the simulation sees it: the carried node is pinned where the pointer is,
  // the pointer follows the other node, and the engine is kept warm.
  function carry(carriedName: string, targetName: string, others: 'held' | 'free') {
    const { nodes, simulation } = simulate(SAVED_EXAMPLE, DESKTOP)
    for (let i = 0; i < settleTicks(nodes.length); i++) simulation.tick()
    const carried = nodes.find((n) => n.name === carriedName)!
    const target = nodes.find((n) => n.name === targetName)!

    const held = others === 'held' ? hold(nodes, carried) : []
    simulation.alphaTarget(0.3)
    let framesInReach = 0
    for (let frame = 0; frame < 60; frame++) {
      carried.fx = target.x
      carried.fy = target.y
      simulation.tick()
      const apart = Math.hypot((carried.x ?? 0) - (target.x ?? 0), (carried.y ?? 0) - (target.y ?? 0))
      if (apart < nodeRadius(carried.degree) + nodeRadius(target.degree) - 4) framesInReach++
    }
    return { framesInReach, nodes, held, carried }
  }

  it.each([
    ['two entities that are not related', 'Marcus Webb', 'Priya Raman'],
    ['two that are', 'Dr. Sarah Chen', 'Helix Labs'],
    ['an entity related to nothing', '2021', 'Rotterdam'],
  ])('can be done: %s', (_what, carried, target) => {
    expect(carry(carried, target, 'held').framesInReach).toBe(60)
  })

  it('could not be done while the rest of the map was free to move', () => {
    // The guard on the measurement: without the hold, the entity being
    // approached is pushed away as the other arrives, and is within reach
    // less than half of the time the pointer is on it.
    expect(carry('Marcus Webb', 'Priya Raman', 'free').framesInReach).toBeLessThan(30)
  })

  it('holds everything but the carried entity, and lets all of it go again', () => {
    const { nodes, held, carried } = carry('Marcus Webb', 'Priya Raman', 'held')

    expect(held).toHaveLength(nodes.length - 1)
    expect(held).not.toContain(carried)

    letGo(held)
    for (const node of held) {
      expect(node.fx).toBeUndefined()
      expect(node.fy).toBeUndefined()
    }
  })

  it('leaves alone a node that something else is already holding', () => {
    const fixed: Placed = { id: 'a', name: 'Helix', degree: 1, x: 5, y: 5, fx: 5, fy: 5 }
    const free: Placed = { id: 'b', name: 'Orbit', degree: 1, x: 40, y: 0 }
    const carried: Placed = { id: 'c', name: 'Delft', degree: 1, x: 0, y: 0 }

    const held = hold([fixed, free, carried], carried)
    expect(held).toEqual([free])

    letGo(held)
    expect(fixed.fx).toBe(5)
  })
})

describe('fitting the map to its space', () => {
  it.each([
    ['a laptop', DESKTOP],
    ['a laptop with the panel open', BESIDE_PANEL],
    ['a phone', PHONE],
  ])('shows every entity and the whole of its name on %s', (_where, canvas) => {
    const { view, boxes } = onCanvas(settle(SAVED_EXAMPLE, canvas), canvas)
    // Names are drawn at the map's scale from this zoom up, which is what
    // makes the boxes below the names as drawn.
    expect(view.zoom).toBeGreaterThanOrEqual(NAMES_FROM)
    for (const box of boxes) {
      expect(box.left, box.name).toBeGreaterThanOrEqual(0)
      expect(box.right, box.name).toBeLessThanOrEqual(canvas.width)
      expect(box.top, box.name).toBeGreaterThanOrEqual(0)
      // The byline sits over the bottom of the canvas.
      expect(box.bottom, box.name).toBeLessThanOrEqual(canvas.height - 30)
    }
  })

  it('uses the space: the map reaches most of the way across or down', () => {
    for (const canvas of [DESKTOP, BESIDE_PANEL, PHONE]) {
      const { boxes } = onCanvas(settle(SAVED_EXAMPLE, canvas), canvas)
      const across = Math.max(...boxes.map((b) => b.right)) - Math.min(...boxes.map((b) => b.left))
      const down = Math.max(...boxes.map((b) => b.bottom)) - Math.min(...boxes.map((b) => b.top))
      expect(Math.max(across / canvas.width, down / canvas.height)).toBeGreaterThan(0.7)
      expect(Math.min(across / canvas.width, down / canvas.height)).toBeGreaterThan(0.45)
    }
  })

  it('does not blow a graph of two entities up to fill the screen', () => {
    const pair: Placed[] = [
      { id: 'a', name: 'Helix', degree: 1, x: -20, y: 0 },
      { id: 'b', name: 'Orbit', degree: 1, x: 20, y: 0 },
    ]
    const view = frame(pair, DESKTOP, 'named')!
    expect(view.zoom).toBeLessThanOrEqual(1.8)
    expect(view.x).toBeCloseTo(0, 5)
  })

  it('keeps clear of whatever is laid over the canvas', () => {
    const nodes = settle(SAVED_EXAMPLE, DESKTOP)
    const plain = frame(nodes, DESKTOP, 'named')!
    const under = frame(nodes, DESKTOP, 'named', { top: 60 })!
    // More kept clear at the top: the map is smaller, or sits lower, or both.
    expect(under.zoom).toBeLessThanOrEqual(plain.zoom)
    expect(under.y).toBeLessThan(plain.y)
  })

  it('has nothing to say about a graph that has not been placed yet', () => {
    expect(frame([], DESKTOP, 'named')).toBeNull()
    expect(frame([{ id: 'a', name: 'Helix', degree: 0 }], DESKTOP, 'named')).toBeNull()
  })
})

describe('sameGround', () => {
  it('holds when the side panel opens, so that selecting an entity does not move the others', () => {
    expect(sameGround(DESKTOP, BESIDE_PANEL)).toBe(true)
    expect(sameGround(DESKTOP, { width: 1380, height: 640 })).toBe(true)
  })

  it('does not hold when a phone is turned on its side, or a small window is made large', () => {
    expect(sameGround(PHONE, { width: 844, height: 242 })).toBe(false)
    expect(sameGround({ width: 700, height: 420 }, { width: 1700, height: 900 })).toBe(false)
  })
})

describe('labelBox', () => {
  it('is as wide as the name, up to a limit, and reaches below the circle', () => {
    const short = labelBox({ name: 'Helix', degree: 2 })
    const long = labelBox({ name: 'Delft University of Technology', degree: 3 })
    const endless = labelBox({ name: 'x'.repeat(200), degree: 1 })

    expect(long.halfWidth).toBeGreaterThan(short.halfWidth)
    expect(endless.halfWidth).toBe(labelBox({ name: 'x'.repeat(400), degree: 1 }).halfWidth)
    expect(short.below).toBeGreaterThan(short.above)
    expect(short.above).toBeGreaterThanOrEqual(nodeRadius(2))
  })

  it('gives a name in Chinese or Japanese the width its letters take', () => {
    // Ten Latin letters and five Han characters are about as wide as each other.
    expect(nameWidth('螺旋实验室')).toBeGreaterThan(nameWidth('Helix Labs') * 0.9)
    expect(labelBox({ name: '代尔夫特理工大学', degree: 1 }).halfWidth).toBeGreaterThan(
      labelBox({ name: 'Delft', degree: 1 }).halfWidth * 2,
    )
  })
})

describe('the size of a name', () => {
  const leaf = { degree: 1 }
  const hub = { degree: 6 }

  it('is never larger than the room the layout kept for it, at any zoom at which every entity is named', () => {
    // Drawn at a fixed size on screen, a name outgrew its room as soon as the
    // map was fitted below full size: at sixty entities, eight pairs of names
    // were over each other.
    for (let zoom = NAMES_FROM; zoom <= 8; zoom += 0.01) {
      expect(nameAt(zoom, 'named', leaf, false), `at zoom ${zoom.toFixed(2)}`).toBeLessThanOrEqual(NAME_FONT)
    }
  })

  it('is part of the map: nine units, whatever the zoom, while that can be read', () => {
    expect(nameAt(0.95, 'named', leaf, false)).toBeCloseTo(9)
    expect(nameAt(1.5, 'named', leaf, false)).toBeCloseTo(9)
  })

  it('stops growing at fourteen pixels on screen', () => {
    expect(nameAt(4, 'named', leaf, false)! * 4).toBeCloseTo(14)
  })

  it('is not drawn where it would be too small to read, except for the well-connected and the selected', () => {
    const farOut = NAMES_FROM - 0.05
    expect(nameAt(farOut, 'named', leaf, false)).toBeNull()
    expect(nameAt(farOut, 'named', hub, false)! * farOut).toBeCloseTo(11)
    expect(nameAt(farOut, 'named', leaf, true)! * farOut).toBeCloseTo(11)
  })

  it('goes only to the well-connected and the selected in a graph too large to name every entity', () => {
    expect(nameAt(1.5, 'dotted', leaf, false)).toBeNull()
    expect(nameAt(1.5, 'dotted', leaf, true)).not.toBeNull()
    expect(nameAt(0.5, 'dotted', hub, false)! * 0.5).toBeCloseTo(11)
    expect(nameAt(4, 'dotted', hub, false)! * 4).toBeCloseTo(14)
  })
})

describe('the box a name is written in', () => {
  const entity = { id: 'helix', name: 'Helix Labs', degree: 4, x: 100, y: 50 }
  const dotEdge = entity.y + nodeRadius(entity.degree)

  it('is centred under the dot, and as wide as the name is drawn', () => {
    const box = nameBox(entity, NAME_FONT, 46, 1, false)
    expect(box.left + box.width / 2).toBeCloseTo(100)
    expect(box.width).toBeGreaterThanOrEqual(46)
    expect(box.width).toBeLessThan(46 + 6)
  })

  it('starts below the dot and is tall enough for letters that hang below the line', () => {
    const box = nameBox(entity, NAME_FONT, 46, 1, false)
    expect(box.top).toBeGreaterThan(dotEdge)
    expect(box.top).toBeLessThan(dotEdge + 3)
    expect(box.top + box.height).toBeGreaterThan(dotEdge + 3 + NAME_FONT * 1.15)
  })

  it('is lower under a selected entity, whose ring takes the room', () => {
    expect(nameBox(entity, NAME_FONT, 46, 1, true).top).toBeGreaterThan(nameBox(entity, NAME_FONT, 46, 1, false).top)
  })

  it('keeps the same distance from the dot on screen, whatever the zoom', () => {
    const near = nameBox(entity, NAME_FONT, 46, 1, false).top - dotEdge
    const far = nameBox(entity, NAME_FONT, 46, 0.5, false).top - dotEdge
    expect(far * 0.5).toBeCloseTo(near * 1)
  })
})

describe('the dots a name reaches', () => {
  const own: Placed = { id: 'own', name: 'Delft University of Technology', degree: 1, x: 0, y: 0 }
  const box = { left: -60, top: 8, width: 120, height: 14 }
  const at = (id: string, x: number, y: number, degree = 1): Placed => ({ id, name: id, degree, x, y })

  it('are the other entities whose dots it lies over', () => {
    const under = at('under', 40, 15)
    const beside = at('beside', 63, 15)
    const reached = dotsOn(box, [own, under, beside, at('clear', 200, 15), at('above', 0, -40)], own, 0)
    expect(reached.map((n) => n.id)).toEqual(['under', 'beside'])
  })

  it('are never the entity’s own, though its dot touches its name', () => {
    expect(dotsOn(box, [own], own, 3)).toEqual([])
  })

  it('include a dot that only the margin for a press brings within reach', () => {
    const near = at('near', 60 + nodeRadius(1) + 2, 15)
    expect(dotsOn(box, [near], own, 0)).toEqual([])
    expect(dotsOn(box, [near], own, 3)).toEqual([near])
  })

  it('go by the distance to the corner, for a dot that is diagonally off one', () => {
    const r = nodeRadius(1)
    // Past the right edge by most of a radius, and above the top by the same: outside the circle's reach.
    const corner = at('corner', 60 + r * 0.8, 8 - r * 0.8)
    expect(dotsOn(box, [corner], own, 0)).toEqual([])
  })

  it('leave out an entity that has not been placed yet', () => {
    expect(dotsOn(box, [{ id: 'new', name: 'new', degree: 1 }], own, 3)).toEqual([])
  })
})

describe('a box with others taken out of it', () => {
  const box: Box = { left: 0, top: 0, width: 100, height: 20 }
  const area = (boxes: Box[]) => boxes.reduce((sum, b) => sum + b.width * b.height, 0)
  const overlap = (a: Box, b: Box) =>
    Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top))
  /** The pieces lie inside the box, off the holes and off each other, and nothing else of the box is missing. */
  const expectExact = (pieces: Box[], holes: Box[], missing: number) => {
    for (const piece of pieces) {
      expect(piece.width).toBeGreaterThan(0)
      expect(piece.height).toBeGreaterThan(0)
      expect(overlap(piece, box)).toBeCloseTo(piece.width * piece.height)
      for (const hole of holes) expect(overlap(piece, hole)).toBe(0)
      for (const other of pieces) if (other !== piece) expect(overlap(piece, other)).toBe(0)
    }
    expect(area(pieces)).toBeCloseTo(100 * 20 - missing)
  }

  it('is the box itself when there is nothing to take out', () => {
    expect(without(box, [])).toEqual([box])
    expect(without(box, [{ left: 200, top: 0, width: 10, height: 10 }])).toEqual([box])
  })

  it('is the box around a hole in its middle', () => {
    const hole = { left: 40, top: 5, width: 10, height: 10 }
    expectExact(without(box, [hole]), [hole], 100)
  })

  it('loses only the part of a hole that is in it', () => {
    // Over the top right corner: 10 wide and 8 high of it are inside.
    const hole = { left: 90, top: -12, width: 30, height: 20 }
    expectExact(without(box, [hole]), [hole], 80)
  })

  it('is nothing at all under a hole that covers it', () => {
    expect(without(box, [{ left: -5, top: -5, width: 200, height: 50 }])).toEqual([])
  })

  it('is cut in two by a hole that goes through it', () => {
    const hole = { left: 45, top: -10, width: 10, height: 40 }
    const pieces = without(box, [hole])
    expect(pieces).toHaveLength(2)
    expectExact(pieces, [hole], 200)
  })

  it('takes out every hole, where they overlap each other too', () => {
    const holes = [
      { left: 10, top: 4, width: 12, height: 12 },
      { left: 18, top: 8, width: 12, height: 30 },
      { left: 70, top: -5, width: 8, height: 10 },
    ]
    // 12x12, then 12x12 of the second less the 4x8 they share, then 8x5.
    expectExact(without(box, holes), holes, 144 + (144 - 32) + 40)
  })
})

describe('the part of a name that takes a press', () => {
  const own: Placed = { id: 'own', name: 'Rotterdam', degree: 3, x: 0, y: 0 }
  const box: Box = { left: -40, top: 8, width: 80, height: 14 }

  it('is the whole of its box when no other entity’s dot is on it', () => {
    const far: Placed = { id: 'far', name: 'far', degree: 1, x: 300, y: 0 }
    expect(clearOfDots(box, [own, far], own, 3)).toEqual([box])
  })

  it('leaves another entity’s dot alone, with the margin a press on that dot is given', () => {
    const other: Placed = { id: 'other', name: 'other', degree: 1, x: 10, y: 8 }
    const reach = nodeRadius(1) + 3
    const pieces = clearOfDots(box, [own, other], own, 3)
    expect(pieces.length).toBeGreaterThan(0)
    // No piece comes inside the square the dot and its margin fit in. (A hair's breadth is rounding.)
    const hair = 1e-9
    for (const piece of pieces) {
      const across = Math.min(piece.left + piece.width, other.x! + reach) - Math.max(piece.left, other.x! - reach)
      const down = Math.min(piece.top + piece.height, other.y! + reach) - Math.max(piece.top, other.y! - reach)
      expect(across > hair && down > hair).toBe(false)
    }
    // And the rest of the name is still there: to the left of the dot, and to the right.
    expect(pieces.some((piece) => piece.left + piece.width <= other.x! - reach + hair)).toBe(true)
    expect(pieces.some((piece) => piece.left >= other.x! + reach - hair)).toBe(true)
  })
})

describe('moving the view from one fit to the next', () => {
  const from = { zoom: 1, x: 0, y: 0 }
  const to = { zoom: 1.8, x: 100, y: -40 }

  it('starts where the view is and ends where it is going', () => {
    expect(between(from, to, 0)).toEqual(from)
    expect(between(from, to, 1)).toEqual(to)
  })

  it('does not go past either end, whatever it is asked for', () => {
    expect(between(from, to, -0.3)).toEqual(from)
    expect(between(from, to, 1.7)).toEqual(to)
  })

  it('covers most of the way early and slows as it arrives', () => {
    const half = between(from, to, 0.5)
    expect(half.x).toBeCloseTo(75)
    expect(half.y).toBeCloseTo(-30)
    expect(half.zoom).toBeCloseTo(1.6)
    const late = between(from, to, 0.9)
    expect(to.x - late.x).toBeLessThan(late.x - half.x)
  })
})

describe('a view that is already the fit', () => {
  const view = { zoom: 1.8, x: 10.4, y: 6.2 }

  // The fit is worked out afresh each time, and comes out a hair off what is shown.
  it('is the same view to within what can be seen', () => {
    expect(sameView(view, { zoom: 1.8, x: 10.37, y: 6.24 })).toBe(true)
    expect(sameView(view, { zoom: 1.8005, x: 10.4, y: 6.2 })).toBe(true)
  })

  it('is not, once the map would move by a pixel or change size by a hundredth', () => {
    expect(sameView(view, { zoom: 1.8, x: 11, y: 6.2 })).toBe(false)
    expect(sameView(view, { zoom: 1.82, x: 10.4, y: 6.2 })).toBe(false)
  })

  it('goes by pixels, so the same step in the graph counts for more when it is drawn larger', () => {
    expect(sameView({ zoom: 0.5, x: 0, y: 0 }, { zoom: 0.5, x: 0.8, y: 0 })).toBe(true)
    expect(sameView({ zoom: 4, x: 0, y: 0 }, { zoom: 4, x: 0.8, y: 0 })).toBe(false)
  })
})

describe('the dot a point is on', () => {
  const at = (id: string, x: number, y: number, degree = 1): Placed => ({ id, name: id, degree, x, y })
  const helix = at('helix', 0, 0, 9)
  const delft = at('delft', 100, 0)

  it('is the entity whose dot the point is inside', () => {
    expect(dotAt({ x: 2, y: -3 }, [helix, delft], 0)).toBe(helix)
    expect(dotAt({ x: 101, y: 1 }, [helix, delft], 0)).toBe(delft)
  })

  it('is nobody’s where there is only a name, or nothing', () => {
    // Just under the dot, where its name is written.
    expect(dotAt({ x: 0, y: nodeRadius(9) + 8 }, [helix, delft], 3)).toBeUndefined()
    expect(dotAt({ x: 50, y: 50 }, [helix, delft], 3)).toBeUndefined()
  })

  it('reaches as far past the dot’s edge as a press on it does', () => {
    const edge = nodeRadius(1)
    expect(dotAt({ x: 100 + edge + 2, y: 0 }, [helix, delft], 0)).toBeUndefined()
    expect(dotAt({ x: 100 + edge + 2, y: 0 }, [helix, delft], 3)).toBe(delft)
  })

  it('is the one drawn last where two dots overlap, which is the one on top', () => {
    const under = at('under', 10, 10)
    const over = at('over', 12, 10)
    expect(dotAt({ x: 11, y: 10 }, [under, over], 0)).toBe(over)
  })

  it('is never an entity that has not been placed yet', () => {
    expect(dotAt({ x: 0, y: 0 }, [{ id: 'new', name: 'new', degree: 1 }], 3)).toBeUndefined()
  })
})
