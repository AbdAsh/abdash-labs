/**
 * A press on the map, and how long it stays a click.
 *
 * The graph library takes a press for a drag the moment the pointer moves.
 * With a mouse that is one pixel while the button is down, and with a finger
 * two: the press is then a drag that went nowhere, and the entity under it is
 * not selected. No hand is that still, and some mice report a movement with
 * every press.
 *
 * So the movement of a press is kept from the library until it has travelled
 * far enough to be meant. Nothing is dragged or panned in the meantime, and
 * letting go is a click. Past that distance everything is let through, and the
 * library carries on from where the pointer now is.
 *
 * The library has a second way of losing a click, and it is answered here
 * too. It listens for the end of a press on the map alone, and marks a drag
 * whenever a pointer moves over the map with a button down. So a mouse let go
 * off the map, or a drag that began somewhere else and only passes over it,
 * left it believing a drag was still going on: nothing under the pointer was
 * found after that, and the next click on the map was thrown away. A press on
 * the canvas now holds on to its pointer, which brings the release back to the
 * canvas wherever it happens, and a drag that is not the map's own is kept
 * from the library while it is over the map.
 *
 * Nothing here knows about the graph. It is given the map to watch for presses
 * and the window to watch for what follows them, because once a button is down
 * the library does its own listening on the window.
 */

/**
 * How far a press can travel, in pixels, and still be a click. The library's
 * own figure for an entity that is nudged while it is pressed.
 */
export const DRAG_STARTS_AT = 5

/**
 * Two clicks inside this window, in the same place, are a double click. Half a
 * second is what operating systems allow by default, and a hand that is used
 * to that should not find its second click taken for something else.
 */
export const DOUBLE_CLICK_MS = 500

/** How far apart, in pixels, the two clicks of a double click can land. A finger is not a mouse. */
export const DOUBLE_CLICK_REACH = 24

export interface Press {
  /** The pointer that is down. */
  pointer: number
  /** Where it went down. */
  x: number
  y: number
  /** It has travelled past `DRAG_STARTS_AT`, or a second finger has joined it: not a click any more. */
  dragged: boolean
}

type Listens = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>

/** The map: something to listen on, that can say whether a thing is inside it. */
type MapLike = Listens & { contains?: (other: Node | null) => boolean }

export interface PressWatch {
  /** The press in progress, if there is one. */
  readonly press: Press | null
  stop(): void
}

const CAPTURE = { capture: true, passive: true }

/** Holds on to a pointer that went down on the canvas, so that its release is the canvas's wherever it happens. */
function holdOn(target: EventTarget | null, pointerId: number): void {
  const canvas = target as (Element & { setPointerCapture?: (id: number) => void }) | null
  // Not a button laid over the map: that is pressed and let go like any button.
  if (canvas?.tagName !== 'CANVAS') return
  try {
    canvas.setPointerCapture?.(pointerId)
  } catch {
    // A pointer that is already gone cannot be held, and does not need to be.
  }
}

/**
 * Watches `map` for presses, and `view` (the window) for their movement and
 * their end. `onPress` is told when a press begins, and where, and `onRelease`
 * when it is over, by which time `press` is null again.
 *
 * It has to be listening on the window before the library is, which means
 * before the first press: the library starts listening there when a button
 * goes down, and listeners are called in the order they were added.
 */
export function watchPresses(
  map: MapLike,
  view: Listens,
  onPress: (press: Press) => void = () => {},
  onRelease: () => void = () => {},
): PressWatch {
  let press: Press | null = null

  const down = (event: Event) => {
    const { pointerId, clientX, clientY, target } = event as PointerEvent
    if (press && press.pointer !== pointerId) {
      // A second finger: a pinch, which is nobody's click.
      press.dragged = true
      return
    }
    // The same pointer going down again means its release never arrived.
    press = { pointer: pointerId, x: clientX, y: clientY, dragged: false }
    holdOn(target, pointerId)
    onPress(press)
  }

  const travel = (event: Event) => {
    const { pointerId, clientX, clientY, buttons, target } = event as PointerEvent
    if (!press) {
      // A button is down and the press was not on the map: somebody else's drag, passing over.
      if (buttons && map.contains?.(target as Node | null)) event.stopImmediatePropagation()
      return
    }
    if (press.dragged || pointerId !== press.pointer) return
    if (Math.hypot(clientX - press.x, clientY - press.y) > DRAG_STARTS_AT) press.dragged = true
    else event.stopImmediatePropagation()
  }

  // The mouse and touch events a browser sends after each pointer event. The
  // library pans and drags by these, so they are held back for as long as the
  // pointer events are.
  const follow = (event: Event) => {
    if (press && !press.dragged) event.stopImmediatePropagation()
  }

  const release = () => {
    if (!press) return
    press = null
    onRelease()
  }

  map.addEventListener('pointerdown', down, CAPTURE)
  view.addEventListener('pointermove', travel, CAPTURE)
  view.addEventListener('mousemove', follow, CAPTURE)
  view.addEventListener('touchmove', follow, CAPTURE)
  view.addEventListener('pointerup', release, CAPTURE)
  view.addEventListener('pointercancel', release, CAPTURE)

  return {
    get press() {
      return press
    },
    stop() {
      press = null
      map.removeEventListener('pointerdown', down, CAPTURE)
      view.removeEventListener('pointermove', travel, CAPTURE)
      view.removeEventListener('mousemove', follow, CAPTURE)
      view.removeEventListener('touchmove', follow, CAPTURE)
      view.removeEventListener('pointerup', release, CAPTURE)
      view.removeEventListener('pointercancel', release, CAPTURE)
    },
  }
}

export interface Click {
  /** The entity that was clicked. */
  id: string
  /** When, in milliseconds. */
  at: number
  x: number
  y: number
}

/**
 * The entity a click is the second click on: the one clicked just before, in
 * the same place.
 *
 * `on` is the entity this click is on, or null when it is on a relation, on
 * empty space or off the map. `moved` says that the first entity is no longer
 * where it was when it was clicked, and that is the case that needs saying:
 * the first click opens the panel, the map moves to make room for it or is
 * covered by it, and by the second click what is under the pointer is another
 * entity, a relation, nothing, or the panel. A click there is still the
 * second half of the double click. With nothing moved (the panel was already
 * open), a quick click on the relation or the entity next door is a click on
 * that, and only a click on the same entity is a second click.
 */
export function secondClickOn(
  first: Click | null,
  now: Omit<Click, 'id'>,
  on: string | null,
  moved: boolean,
): string | null {
  if (!first) return null
  if (now.at - first.at >= DOUBLE_CLICK_MS) return null
  if (Math.hypot(now.x - first.x, now.y - first.y) > DOUBLE_CLICK_REACH) return null
  return on === first.id || moved ? first.id : null
}

/** How long after the wheel was turned over the map a change of view is still put down to it, in milliseconds. */
const WHEEL_LASTS_MS = 250

/**
 * Whether a change of view is the visitor's doing: they are dragging on the
 * map, or have just turned the wheel over it.
 *
 * The library reports every change of view and does not say whose it was, and
 * the map's own fits change it too. `wheeledAt` is when the wheel was last
 * turned, on the same clock as `now`, and null if it never was. Never is not
 * nought: the page's clock starts at nought, so a wheel "last turned at 0"
 * had just been turned for the first quarter second of every page.
 */
export function isVisitors(press: Press | null, wheeledAt: number | null, now: number): boolean {
  return press?.dragged === true || (wheeledAt !== null && now - wheeledAt < WHEEL_LASTS_MS)
}
