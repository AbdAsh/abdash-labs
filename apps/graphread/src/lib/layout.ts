/**
 * Where things go on the entity map, and how the map is fitted to its space.
 *
 * The graph library lays a graph out with three forces at their defaults: links
 * pull related entities to thirty units apart, every entity pushes every other
 * away, and the whole is kept centred. That is tuned for bare dots. Here every
 * dot has a name under it, and most documents mention things nothing else is
 * related to, and both went wrong together:
 *
 *   - Thirty units is less than the width of most names, so a group of related
 *     entities was a knot of text.
 *   - Centring moves the graph as a whole and holds no single entity in place.
 *     One with no relations is pushed by all the others and pulled by none, so
 *     it drifted out until the simulation cooled. Fitting the view then had to
 *     take in those strays, and the related entities, which are the point, got
 *     a twentieth of the picture.
 *
 * `arrange` retunes the two forces that are there and adds the two that were
 * missing: one that draws everything toward the middle, more strongly along
 * the canvas's short side so that the layout takes the canvas's shape, and one
 * that gives each entity the room its name takes. `frame` then says how to show
 * the result: the zoom and the centre at which every entity and its name are
 * inside the canvas.
 *
 * Both are functions of plain numbers and of the simulation's nodes, so a test
 * can run them on a real graph without a canvas.
 */

/** A node as the simulation holds it. */
export interface Placed {
  id: string
  name: string
  degree: number
  x?: number
  y?: number
  vx?: number
  vy?: number
  /** Set while a node is held in place: the simulation puts it back here on every tick. */
  fx?: number
  fy?: number
}

/** What the graph component and a bare simulation both offer: read a force, or put one in. */
export interface ForceHost {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- d3's forces are untyped
  d3Force(name: string, force?: unknown): any
}

/** The space the map is drawn in, in pixels. */
export interface Ground {
  width: number
  height: number
}

/**
 * How many entities there are to draw, as far as it changes what is drawn:
 *
 *   named   every entity has its name under it
 *   dotted  only the well-connected are named; the rest are dots, kept apart
 *   dense   too many to keep apart pair by pair on every tick
 */
export type Density = 'named' | 'dotted' | 'dense'

/** Everything `arrange` goes by. Plain values, so a change in them is easy to see. */
export interface Setting {
  density: Density
  /** Width over height of the spread the entities should come to. */
  shape: number
  /** How much space each entity has: 1 where there is plenty, less where the layout has to be drawn in. */
  room: number
}

/** The view of the map: the zoom, and the point of the graph at the middle of the canvas. */
export interface View {
  zoom: number
  x: number
  y: number
}

interface Force {
  (alpha: number): void
  initialize?: (nodes: Placed[]) => void
}

/**
 * Past this many visible nodes, only the well-connected ones get a label.
 * Drawing four hundred strings a frame is what turns a 60fps graph into a
 * slideshow, and four hundred overlapping strings are unreadable anyway.
 */
export const LABEL_BUDGET = 120

/** Past this many, the entities are too many to keep apart pair by pair every tick. */
const APART_BUDGET = 600

export function densityOf(nodeCount: number): Density {
  if (nodeCount <= LABEL_BUDGET) return 'named'
  return nodeCount <= APART_BUDGET ? 'dotted' : 'dense'
}

export function nodeRadius(degree: number): number {
  return 3 + Math.sqrt(degree) * 2.2
}

/* ── Names ──────────────────────────────────────────────────────────────── */

/**
 * The height of a name's letters, in the units the simulation works in.
 *
 * A name is part of the map: it is drawn at this size and grows and shrinks
 * with the zoom like the circle above it, which is what lets the layout give
 * it exactly the room it takes. `nameAt` keeps that within what can be read.
 */
export const NAME_FONT = 9
/** Names stop growing here: zooming in is for telling neighbours apart. */
const NAME_MAX_PX = 14
/** Below this a name is too small to read, and is not drawn at the map's scale. */
const NAME_MIN_PX = 8
/** The size of the names that are still drawn when the rest are too small: the well-connected entities'. */
const NAME_ALONE_PX = 11

/** The zoom from which every entity of a graph small enough to be named has its name drawn. */
export const NAMES_FROM = NAME_MIN_PX / NAME_FONT

/**
 * The size to draw an entity's name at, in graph units, or null when it is not
 * drawn at this zoom.
 *
 * Where every entity is named and the map is close enough for the names to be
 * read, each is drawn at the size the layout kept room for, and never larger:
 * that is what keeps them off one another. Further out, and in a graph too
 * large for every entity to be named, only the well-connected entities and the
 * selected one are named, at a fixed size on screen.
 */
export function nameAt(
  zoom: number,
  density: Density,
  node: Pick<Placed, 'degree'>,
  selected: boolean,
): number | null {
  if (density === 'named' && zoom >= NAMES_FROM) return Math.min(NAME_FONT, NAME_MAX_PX / zoom)
  if (node.degree <= 2 && !selected) return null
  return Math.min(NAME_MAX_PX, Math.max(NAME_ALONE_PX, NAME_FONT * zoom)) / zoom
}

// Latin text in the interface's typeface runs a little over half its height a
// letter. Han, kana, hangul and full-width forms are as wide as they are high.
const NARROW = 0.52
const isWide = (codePoint: number): boolean =>
  (codePoint >= 0x1100 && codePoint <= 0x115f) ||
  (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
  (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
  (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
  (codePoint >= 0xff00 && codePoint <= 0xff60) ||
  codePoint >= 0x20000

/** How wide a name is drawn, in graph units. An estimate: there is no canvas to measure with here. */
export function nameWidth(name: string): number {
  let width = 0
  for (const letter of name) width += (isWide(letter.codePointAt(0) ?? 0) ? 1 : NARROW) * NAME_FONT
  return width
}

const NAME_LINE = 11
const NAME_BELOW_NODE = 3
/** A name longer than this is still drawn whole, but is not given the whole width. */
const NAME_MAX_HALF_WIDTH = 78
const BREATHING_ROOM = 4
/** How far past just-touching two nodes are moved, so that at rest they are clear of each other and not a rounding error inside. */
const CLEARANCE = 1

interface Room {
  halfWidth: number
  above: number
  below: number
}

/** The room a node takes with its name under it, measured from its centre. */
export function labelBox(node: Pick<Placed, 'name' | 'degree'>): Room {
  const r = nodeRadius(node.degree)
  return {
    halfWidth: Math.max(r, Math.min(NAME_MAX_HALF_WIDTH, nameWidth(node.name) / 2)) + BREATHING_ROOM,
    above: r + BREATHING_ROOM,
    below: r + NAME_BELOW_NODE + NAME_LINE + BREATHING_ROOM,
  }
}

/** The room a node takes when it is not named: its circle. */
function circleBox(node: Pick<Placed, 'degree'>): Room {
  const r = nodeRadius(node.degree) + 2
  return { halfWidth: r, above: r, below: r }
}

/* ── Presses ────────────────────────────────────────────────────────────── */

/** A box on the map, in graph units. */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/** How far below its dot a name is written, in pixels: further under the ring a selected entity wears. */
const NAME_GAP_PX = 3
const NAME_GAP_SELECTED_PX = 6
/** How far around a name a press still counts as on it, in pixels. */
const NAME_PRESS_MARGIN_PX = 2

/** Where an entity's name starts, below its dot. */
export function nameTop(node: Pick<Placed, 'y' | 'degree'>, zoom: number, selected: boolean): number {
  return (node.y ?? 0) + nodeRadius(node.degree) + (selected ? NAME_GAP_SELECTED_PX : NAME_GAP_PX) / zoom
}

/**
 * The box an entity's name is written in, which is where a press on the name
 * lands. `size` is the size the name is drawn at (see `nameAt`) and `width` how
 * wide it comes out at that size, which only the canvas can say.
 */
export function nameBox(
  node: Pick<Placed, 'x' | 'y' | 'degree'>,
  size: number,
  width: number,
  zoom: number,
  selected: boolean,
): Box {
  const margin = NAME_PRESS_MARGIN_PX / zoom
  return {
    left: (node.x ?? 0) - width / 2 - margin,
    top: nameTop(node, zoom, selected) - margin,
    width: width + 2 * margin,
    height: (size * NAME_LINE) / NAME_FONT + 2 * margin,
  }
}

/**
 * The other entities whose dots a box reaches, each dot taken `margin` larger
 * than it is drawn.
 *
 * A long name runs past the room the layout keeps for it, and while the map is
 * settling anything can lie over anything. A press on a dot is always for that
 * dot's entity, so a name gives way wherever one of these is.
 */
export function dotsOn(box: Box, nodes: readonly Placed[], own: Pick<Placed, 'id'>, margin: number): Placed[] {
  return nodes.filter((other) => {
    if (other.id === own.id || other.x === undefined || other.y === undefined) return false
    const reach = nodeRadius(other.degree) + margin
    const across = Math.max(box.left - other.x, 0, other.x - (box.left + box.width))
    const down = Math.max(box.top - other.y, 0, other.y - (box.top + box.height))
    return across * across + down * down < reach * reach
  })
}

/**
 * What is left of a box when others are taken out of it: boxes that do not
 * overlap one another, and together cover the box except where a hole is.
 */
export function without(box: Box, holes: readonly Box[]): Box[] {
  let pieces = [box]
  for (const hole of holes) pieces = pieces.flatMap((piece) => around(piece, hole))
  return pieces
}

/** A box less one hole: the strips above and below the hole, and the ones beside it in between. */
function around(box: Box, hole: Box): Box[] {
  const right = box.left + box.width
  const bottom = box.top + box.height
  const holeLeft = Math.max(box.left, hole.left)
  const holeRight = Math.min(right, hole.left + hole.width)
  const holeTop = Math.max(box.top, hole.top)
  const holeBottom = Math.min(bottom, hole.top + hole.height)
  if (holeLeft >= holeRight || holeTop >= holeBottom) return [box]

  const pieces: Box[] = []
  if (holeTop > box.top) pieces.push({ left: box.left, top: box.top, width: box.width, height: holeTop - box.top })
  if (holeBottom < bottom) pieces.push({ left: box.left, top: holeBottom, width: box.width, height: bottom - holeBottom })
  if (holeLeft > box.left) pieces.push({ left: box.left, top: holeTop, width: holeLeft - box.left, height: holeBottom - holeTop })
  if (holeRight < right) pieces.push({ left: holeRight, top: holeTop, width: right - holeRight, height: holeBottom - holeTop })
  return pieces
}

/**
 * The part of a name's box that takes a press for its entity: all of it but
 * the dots of other entities, each left alone in the square it and `margin`
 * around it fit in.
 *
 * A square and not the circle, so that every edge is straight and can be
 * painted on whole pixels. The picture presses are looked up in goes by exact
 * colours, and an edge that is not on whole pixels is a line of blended ones
 * that are no entity's: across a dot, that is a line on which the dot cannot
 * be pressed.
 */
export function clearOfDots(box: Box, nodes: readonly Placed[], own: Pick<Placed, 'id'>, margin: number): Box[] {
  return without(
    box,
    dotsOn(box, nodes, own, margin).map((dot) => {
      const reach = nodeRadius(dot.degree) + margin
      return { left: (dot.x ?? 0) - reach, top: (dot.y ?? 0) - reach, width: 2 * reach, height: 2 * reach }
    }),
  )
}

/* ── Forces ─────────────────────────────────────────────────────────────── */

/**
 * Draws every node toward the middle, a little.
 *
 * This is what keeps an entity with no relations in the picture: the pull is
 * weak enough that related entities still arrange themselves by their links,
 * and strong enough to balance being pushed away by everything else. Pulling
 * harder down than across (or the other way) is what gives the layout the
 * shape of the canvas.
 */
function gravity(across: number, down: number): Force {
  let nodes: Placed[] = []
  const force: Force = (alpha) => {
    for (const node of nodes) {
      node.vx = (node.vx ?? 0) - (node.x ?? 0) * across * alpha
      node.vy = (node.vy ?? 0) - (node.y ?? 0) * down * alpha
    }
  }
  force.initialize = (list) => {
    nodes = list
  }
  return force
}

/**
 * Keeps nodes out of each other's room.
 *
 * Two that overlap are moved apart across or down, whichever is the smaller
 * part of their size. For two names side by side that is across, and for one
 * above the other it is down, so a crowd of names grows in both directions and
 * not into a single column, which is what moving them the shorter distance
 * does: a name is wide and low, and the shorter distance is nearly always
 * down. `sideways` weighs the choice. At 1 a crowd comes out about as wide as
 * its names are long; lower, and it comes out taller.
 *
 * Like d3's own collision force it works on where the nodes are about to be,
 * and it does not weaken as the simulation cools: an overlap is as wrong at the
 * end as at the start. Moving one pair apart can push either into a third, so
 * each tick goes over the pairs `passes` times, every pass starting from what
 * the one before left. A crowded graph comes to rest in far fewer ticks that
 * way.
 *
 * A node that is held in place is not moved, and the other of the pair makes
 * all of the room.
 */
function apart(room: (node: Placed) => Room, passes: number, sideways: number): Force {
  let nodes: Placed[] = []
  let rooms: Room[] = []
  let x = new Float64Array(0)
  let y = new Float64Array(0)

  const force: Force = () => {
    const count = nodes.length
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < count; i++) {
        const node = nodes[i]!
        x[i] = (node.x ?? 0) + (node.vx ?? 0)
        y[i] = (node.y ?? 0) + (node.vy ?? 0)
      }
      for (let i = 0; i < count; i++) {
        const a = nodes[i]!
        const roomA = rooms[i]!
        const heldA = isHeld(a)
        for (let j = i + 1; j < count; j++) {
          const roomB = rooms[j]!
          const dx = x[j]! - x[i]!
          const across = roomA.halfWidth + roomB.halfWidth + CLEARANCE
          const overlapX = across - Math.abs(dx)
          if (overlapX <= 0) continue
          const dy = y[j]! - y[i]!
          const down = (dy >= 0 ? roomA.below + roomB.above : roomB.below + roomA.above) + CLEARANCE
          const overlapY = down - Math.abs(dy)
          if (overlapY <= 0) continue

          const b = nodes[j]!
          const heldB = isHeld(b)
          if (heldA && heldB) continue
          // Each makes half of the room, unless one of them cannot move.
          const shareA = heldA ? 0 : heldB ? 1 : 0.5
          const shareB = 1 - shareA

          if (overlapX / across <= (overlapY / down) * sideways) {
            const push = overlapX * (dx >= 0 ? 1 : -1)
            a.vx = (a.vx ?? 0) - push * shareA
            b.vx = (b.vx ?? 0) + push * shareB
            x[i] = x[i]! - push * shareA
            x[j] = x[j]! + push * shareB
          } else {
            const push = overlapY * (dy >= 0 ? 1 : -1)
            a.vy = (a.vy ?? 0) - push * shareA
            b.vy = (b.vy ?? 0) + push * shareB
            y[i] = y[i]! - push * shareA
            y[j] = y[j]! + push * shareB
          }
        }
      }
    }
  }
  force.initialize = (list) => {
    nodes = list
    rooms = list.map(room)
    x = new Float64Array(list.length)
    y = new Float64Array(list.length)
  }
  return force
}

const isHeld = (node: Placed): boolean => node.fx != null || node.fy != null

/**
 * Holds every node but the one being carried where it is, and returns the ones
 * it held, for `letGo`.
 *
 * Dropping one entity on another is how two are merged, and the circles have
 * to overlap when it is let go. Left to the forces, the other one does not
 * wait: it is pushed away by the one arriving and pulled about by its links,
 * faster than a hand can follow. So while one entity is carried, the rest of
 * the map stands still.
 */
export function hold(nodes: readonly Placed[], carried: Placed): Placed[] {
  const held: Placed[] = []
  for (const node of nodes) {
    if (node === carried || isHeld(node) || node.x === undefined || node.y === undefined) continue
    node.fx = node.x
    node.fy = node.y
    held.push(node)
  }
  return held
}

export function letGo(held: readonly Placed[]): void {
  for (const node of held) {
    node.fx = undefined
    node.fy = undefined
  }
}

/** How many times a tick goes over the pairs of a graph in which every entity is named. */
const PASSES = 4

/**
 * How many ticks the simulation is run for before it is stopped and the map
 * fitted. Long enough for a crowded graph of named entities to have come to
 * rest with no name over another, which the tests hold it to; the component
 * and the tests both take the number from here.
 */
export function settleTicks(nodeCount: number): number {
  if (densityOf(nodeCount) !== 'named') return Math.min(400, 120 + nodeCount)
  // The slowest measured was sixty long names around one entity, at rest
  // after three hundred. The simulation has cooled to nothing by then, so the
  // extra ticks cost a few seconds in which nothing is seen to move.
  return 360
}

/* ── The setting ────────────────────────────────────────────────────────── */

// The layout follows the canvas's shape only so far: a strip of a canvas does
// not get a strip of a graph.
const SHAPE_MIN = 0.3
const SHAPE_MAX = 2.2
// A name reaches out to either side of its entity and hardly at all above or
// below, so a map of named entities is wider than the spread of the entities
// themselves. For the map to come out the shape of the canvas, the entities
// are spread that much narrower.
const NAMES_WIDEN = 0.35

// Canvas per entity, in square pixels. With this much or more, the layout is
// as open as it reads best. With less it is drawn in, in two steps and not
// continuously, so that a graph growing as a document is read does not have
// its spacing changed with every entity that arrives.
const ROOMY = 30_000
const SNUG = 16_000

export function settingFor(nodeCount: number, ground: Ground): Setting {
  const each = (ground.width * ground.height) / Math.max(1, nodeCount)
  const density = densityOf(nodeCount)
  const canvasShape = ground.width / ground.height - (density === 'named' ? NAMES_WIDEN : 0)
  return {
    density,
    shape: Math.min(SHAPE_MAX, Math.max(SHAPE_MIN, canvasShape)),
    room: each >= ROOMY ? 1 : each >= SNUG ? 0.8 : 0.62,
  }
}

/**
 * Whether a layout made for one space still suits another.
 *
 * It does when the side panel opens or a window is nudged: the map is fitted
 * to the new space, and the entities stay where they are. It does not when a
 * phone is turned on its side or a small window is made large, and then the
 * layout is worth making again.
 */
export function sameGround(a: Ground, b: Ground): boolean {
  const shape = a.width / a.height / (b.width / b.height)
  const area = (a.width * a.height) / (b.width * b.height)
  return shape > 1 / 1.5 && shape < 1.5 && area > 1 / 2 && area < 2
}

/**
 * Sets the simulation up.
 *
 * A graph small enough for every entity to be named is given room for the
 * names, as much as the canvas allows. A larger one is kept compact, as the
 * library has it, because only its best-connected entities are named and a
 * real document's graph has to fit on a screen.
 */
export function arrange(host: ForceHost, setting: Setting): void {
  const named = setting.density === 'named'
  const room = named ? setting.room : 1
  // Pulling `lean` times harder down and as much more gently across spreads
  // the entities about `shape` times as wide as high.
  const lean = Math.sqrt(setting.shape)
  const pull = (named ? 0.07 : 0.04) / room

  host.d3Force('link')?.distance((named ? 84 : 44) * room)
  host
    .d3Force('charge')
    ?.strength((named ? -170 : -55) * room * room)
    .distanceMax(named ? 420 : 280)
  host.d3Force('gravity', gravity(pull / lean, pull * lean))
  // A wide canvas has room for a crowd of names to spread across; a tall one
  // wants it to stack. Measured on crowded graphs: 1 on a laptop and about half
  // on a phone are what bring them to the canvas's shape.
  const sideways = named ? Math.min(1, Math.max(0.45, 0.38 + 0.3 * setting.shape)) : 1
  host.d3Force(
    'apart',
    setting.density === 'dense' ? null : apart(named ? labelBox : circleBox, named ? PASSES : 1, sideways),
  )
}

/* ── The view ───────────────────────────────────────────────────────────── */

/** What is kept clear around the map, in pixels. */
export interface Inset {
  top: number
  right: number
  bottom: number
  left: number
}

// A little air all round, and at the bottom the byline, which sits over the canvas.
const INSET: Inset = { top: 14, right: 14, bottom: 44, left: 14 }

/** A graph of two or three entities is not blown up to fill the space. Names stop growing just short of this. */
const FRAME_MAX_ZOOM = 1.8
const FRAME_MIN_ZOOM = 0.05

/**
 * The view that shows the whole map: every entity, and where entities are
 * named, the whole of every name. Null while there is nothing placed to show.
 */
export function frame(
  nodes: readonly Placed[],
  canvas: Ground,
  density: Density,
  inset: Partial<Inset> = {},
): View | null {
  const clear = { ...INSET, ...inset }
  const room = density === 'named' ? labelBox : circleBox

  let left = Infinity
  let right = -Infinity
  let top = Infinity
  let bottom = -Infinity
  for (const node of nodes) {
    if (node.x === undefined || node.y === undefined) continue
    const box = room(node)
    left = Math.min(left, node.x - box.halfWidth)
    right = Math.max(right, node.x + box.halfWidth)
    top = Math.min(top, node.y - box.above)
    bottom = Math.max(bottom, node.y + box.below)
  }
  if (left === Infinity) return null

  const across = Math.max(1, canvas.width - clear.left - clear.right)
  const down = Math.max(1, canvas.height - clear.top - clear.bottom)
  const zoom = Math.max(
    FRAME_MIN_ZOOM,
    Math.min(FRAME_MAX_ZOOM, across / Math.max(1, right - left), down / Math.max(1, bottom - top)),
  )
  // The middle of the map goes to the middle of what is clear, which is not
  // the middle of the canvas when the insets are unequal.
  return {
    zoom,
    x: (left + right) / 2 - (clear.left - clear.right) / 2 / zoom,
    y: (top + bottom) / 2 - (clear.top - clear.bottom) / 2 / zoom,
  }
}

/**
 * The entity whose dot a point is on, each dot taken `margin` larger than it
 * is drawn. Where two overlap it is the one drawn last, which is the one on
 * top.
 *
 * An entity is carried by its dot and by nothing else. Its name takes a
 * press, but a drag that starts on a name pans the map: names cover a good
 * part of a small screen, and a map that cannot be moved without picking an
 * entity up is worse than one whose names cannot be dragged.
 */
export function dotAt(point: { x: number; y: number }, nodes: readonly Placed[], margin: number): Placed | undefined {
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const node = nodes[i]!
    if (node.x === undefined || node.y === undefined) continue
    if (Math.hypot(node.x - point.x, node.y - point.y) <= nodeRadius(node.degree) + margin) return node
  }
  return undefined
}

/* ── Moving the view ────────────────────────────────────────────────────── */

/**
 * The view part of the way from one to another. `t` goes from 0 to 1, and the
 * view covers most of the way early and slows as it arrives.
 */
export function between(from: View, to: View, t: number): View {
  if (t <= 0) return { ...from }
  if (t >= 1) return { ...to }
  const done = t * (2 - t)
  return {
    zoom: from.zoom + (to.zoom - from.zoom) * done,
    x: from.x + (to.x - from.x) * done,
    y: from.y + (to.y - from.y) * done,
  }
}

/**
 * Whether two views show the same picture, to within what can be seen: less
 * than half a pixel apart, and less than a fifth of a percent in size.
 *
 * The map is fitted again whenever its space changes, and often the fit is
 * the view it already has. Moving the view there anyway is not nothing: the
 * graph library takes every change of view for a drag in progress. See `fit`
 * in GraphView.
 */
export function sameView(a: View, b: View): boolean {
  return Math.abs(a.zoom / b.zoom - 1) < 0.002 && Math.hypot(a.x - b.x, a.y - b.y) * b.zoom < 0.5
}
