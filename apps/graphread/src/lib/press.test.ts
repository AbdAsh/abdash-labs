import { describe, expect, it, vi } from 'vitest'
import { DOUBLE_CLICK_MS, DOUBLE_CLICK_REACH, DRAG_STARTS_AT, isVisitors, secondClickOn, watchPresses } from './press'

/**
 * The map and the window, as far as presses go: two things that can be
 * listened to. Whoever listens after the watch (the graph library does, on
 * both) is `after`, and counts what it is still told about.
 */
function scene() {
  const canvas = { tagName: 'CANVAS', setPointerCapture: vi.fn() }
  const overlaidButton = { tagName: 'BUTTON', setPointerCapture: vi.fn() }
  const map = Object.assign(new EventTarget(), { contains: (node: unknown) => node === canvas || node === overlaidButton })
  const view = new EventTarget()
  const onPress = vi.fn()
  const onRelease = vi.fn()
  const watch = watchPresses(map, view, onPress, onRelease)
  const heard = { pointermove: 0, mousemove: 0, touchmove: 0 }
  for (const type of Object.keys(heard) as (keyof typeof heard)[]) {
    view.addEventListener(type, () => (heard[type] += 1), true)
  }
  const at = (type: string, x: number, y: number, pointerId = 1, more: { target?: unknown; buttons?: number } = {}) => {
    const event = Object.assign(new Event(type), { pointerId, clientX: x, clientY: y, buttons: more.buttons ?? 0 })
    // What the event happened on, which is not the thing it is dispatched from here.
    Object.defineProperty(event, 'target', { value: more.target ?? canvas })
    return event
  }
  return {
    watch,
    heard,
    onPress,
    onRelease,
    canvas,
    overlaidButton,
    view,
    at,
    down: (x: number, y: number, pointerId = 1, target: unknown = canvas) =>
      map.dispatchEvent(at('pointerdown', x, y, pointerId, { target })),
    /** One movement of a mouse: the pointer event, then the mouse event browsers send after it. */
    mouse: (x: number, y: number) => {
      view.dispatchEvent(at('pointermove', x, y))
      view.dispatchEvent(at('mousemove', x, y))
    },
    /** One movement of a finger: the pointer event, then the touch event. */
    finger: (x: number, y: number, pointerId = 1) => {
      view.dispatchEvent(at('pointermove', x, y, pointerId))
      view.dispatchEvent(at('touchmove', x, y, pointerId))
    },
    up: (pointerId = 1) => view.dispatchEvent(at('pointerup', 0, 0, pointerId)),
    cancel: (pointerId = 1) => view.dispatchEvent(at('pointercancel', 0, 0, pointerId)),
  }
}

describe('a press that has not travelled', () => {
  it('keeps a mouse’s movement from everyone listening after it', () => {
    const s = scene()
    s.down(100, 100)
    s.mouse(101, 100)
    s.mouse(102, 101)
    expect(s.heard).toEqual({ pointermove: 0, mousemove: 0, touchmove: 0 })
    expect(s.watch.press?.dragged).toBe(false)
  })

  it('keeps a finger’s movement from them too', () => {
    const s = scene()
    s.down(100, 100)
    s.finger(102, 101)
    expect(s.heard).toEqual({ pointermove: 0, mousemove: 0, touchmove: 0 })
  })

  it('is still a click at the distance the library itself allows an entity', () => {
    const s = scene()
    s.down(100, 100)
    s.mouse(100 + DRAG_STARTS_AT, 100)
    expect(s.heard.pointermove).toBe(0)
    expect(s.watch.press?.dragged).toBe(false)
  })

  it('says a press has begun, each time one does, and where', () => {
    const s = scene()
    s.down(100, 100)
    s.up()
    s.down(300, 200)
    expect(s.onPress).toHaveBeenCalledTimes(2)
    expect(s.onPress).toHaveBeenLastCalledWith(expect.objectContaining({ x: 300, y: 200, dragged: false }))
  })
})

describe('a press that has travelled', () => {
  it('is heard again from the movement that took it past the distance', () => {
    const s = scene()
    s.down(100, 100)
    s.mouse(103, 100)
    s.mouse(100 + DRAG_STARTS_AT + 1, 100)
    expect(s.heard).toEqual({ pointermove: 1, mousemove: 1, touchmove: 0 })
    expect(s.watch.press?.dragged).toBe(true)
  })

  it('stays a drag when the pointer comes back to where it started', () => {
    const s = scene()
    s.down(100, 100)
    s.mouse(120, 100)
    s.mouse(100, 100)
    expect(s.heard.mousemove).toBe(2)
    expect(s.watch.press?.dragged).toBe(true)
  })

  it('measures the distance in a straight line, not along each axis', () => {
    const s = scene()
    s.down(100, 100)
    // Four across and four down is 5.7 away.
    s.mouse(104, 104)
    expect(s.heard.mousemove).toBe(1)
  })
})

describe('the end of a press', () => {
  it('comes when the pointer is let go', () => {
    const s = scene()
    s.down(100, 100)
    s.up()
    expect(s.watch.press).toBeNull()
    s.mouse(101, 100)
    expect(s.heard).toEqual({ pointermove: 1, mousemove: 1, touchmove: 0 })
  })

  it('comes when the browser takes the pointer away', () => {
    const s = scene()
    s.down(100, 100)
    s.cancel()
    expect(s.watch.press).toBeNull()
  })

  it('is not needed for the next one to start from its own place', () => {
    const s = scene()
    s.down(100, 100)
    s.mouse(140, 100)
    // The release never arrived: the window lost the pointer.
    s.down(300, 300)
    expect(s.watch.press).toMatchObject({ x: 300, y: 300, dragged: false })
    s.mouse(301, 300)
    expect(s.heard.mousemove).toBe(1)
  })
})

/**
 * The library listens for the end of a press on the map and nowhere else. A
 * mouse let go off the map was never heard of: the library went on believing
 * the button was down, found nothing under the pointer from then on, and threw
 * the next click away. Holding on to the pointer brings its release back to
 * the canvas, wherever it happens.
 */
describe('a press that may be let go anywhere', () => {
  it('holds on to its pointer, so that the canvas hears of the release', () => {
    const s = scene()
    s.down(100, 100, 7)
    expect(s.canvas.setPointerCapture).toHaveBeenCalledWith(7)
  })

  it('does not hold on for a button laid over the map, which is pressed and let go like any button', () => {
    const s = scene()
    s.down(100, 100, 1, s.overlaidButton)
    expect(s.overlaidButton.setPointerCapture).not.toHaveBeenCalled()
    expect(s.watch.press).not.toBeNull()
  })

  it('is still a press when the browser will not let the pointer be held', () => {
    const s = scene()
    s.canvas.setPointerCapture.mockImplementation(() => {
      throw new Error('InvalidStateError')
    })
    s.down(100, 100)
    expect(s.watch.press).toMatchObject({ x: 100, y: 100 })
    expect(s.onPress).toHaveBeenCalledTimes(1)
  })

  it('does not take the pointer of a second finger from where it is', () => {
    const s = scene()
    s.down(100, 100, 1)
    s.down(180, 100, 2)
    expect(s.canvas.setPointerCapture).toHaveBeenCalledTimes(1)
  })
})

/**
 * The other way to the same dead map: a drag that began somewhere else (text
 * being selected in the panel, say) and passes over the map. The library takes
 * it for a drag of its own, and since the press was never on the map, nothing
 * ever tells it the drag is over.
 */
describe('a drag that began off the map', () => {
  const offMap = { tagName: 'P' }

  it('is kept from the library while it passes over the map', () => {
    const s = scene()
    s.view.dispatchEvent(s.at('pointermove', 300, 200, 1, { buttons: 1 }))
    expect(s.heard.pointermove).toBe(0)
  })

  it('is nobody’s business here while it is over anything else', () => {
    const s = scene()
    s.view.dispatchEvent(s.at('pointermove', 300, 200, 1, { buttons: 1, target: offMap }))
    expect(s.heard.pointermove).toBe(1)
  })

  it('is not what a pointer with no button down is doing, which is looking', () => {
    const s = scene()
    s.view.dispatchEvent(s.at('pointermove', 300, 200, 1, { buttons: 0 }))
    expect(s.heard.pointermove).toBe(1)
  })
})

describe('being told that a press is over', () => {
  it('happens once, when the pointer is let go, and the press is already gone by then', () => {
    const s = scene()
    let stillPressed: unknown = 'not asked'
    s.onRelease.mockImplementation(() => (stillPressed = s.watch.press))
    s.down(100, 100)
    expect(s.onRelease).not.toHaveBeenCalled()
    s.up()
    expect(s.onRelease).toHaveBeenCalledTimes(1)
    expect(stillPressed).toBeNull()
  })

  it('happens when the browser takes the pointer away, too', () => {
    const s = scene()
    s.down(100, 100)
    s.cancel()
    expect(s.onRelease).toHaveBeenCalledTimes(1)
  })

  it('does not happen for a pointer let go that was never down on the map', () => {
    const s = scene()
    s.up()
    s.down(100, 100)
    s.up()
    s.up()
    expect(s.onRelease).toHaveBeenCalledTimes(1)
  })
})

describe('what is not a press on the map', () => {
  it('is left alone: movement with nothing pressed', () => {
    const s = scene()
    s.mouse(10, 10)
    s.finger(12, 12)
    expect(s.heard).toEqual({ pointermove: 2, mousemove: 1, touchmove: 1 })
  })

  it('is a second finger, which makes the first a gesture and not a click', () => {
    const s = scene()
    s.down(100, 100, 1)
    s.down(180, 100, 2)
    expect(s.watch.press?.dragged).toBe(true)
    s.finger(101, 100, 1)
    expect(s.heard).toEqual({ pointermove: 1, mousemove: 0, touchmove: 1 })
    expect(s.onPress).toHaveBeenCalledTimes(1)
  })

  it('is another pointer’s movement, which is not this press travelling', () => {
    const s = scene()
    s.down(100, 100, 1)
    s.finger(400, 400, 7)
    expect(s.watch.press?.dragged).toBe(false)
    expect(s.heard.pointermove).toBe(1)
  })
})

describe('when the watch is stopped', () => {
  it('nothing is kept from anyone', () => {
    const s = scene()
    s.watch.stop()
    s.down(100, 100)
    s.mouse(101, 100)
    expect(s.watch.press).toBeNull()
    expect(s.heard).toEqual({ pointermove: 1, mousemove: 1, touchmove: 0 })
    expect(s.onPress).not.toHaveBeenCalled()
  })
})

describe('the second click of a double click', () => {
  const first = { id: 'helix', at: 1000, x: 400, y: 300 }
  const soon = { at: 1200, x: 403, y: 298 }

  it('is the click that follows soon enough, in the same place, on the same entity', () => {
    expect(secondClickOn(first, { at: 1000 + DOUBLE_CLICK_MS - 1, x: 403, y: 298 }, 'helix', false)).toBe('helix')
  })

  it('is not a click that comes too late', () => {
    expect(secondClickOn(first, { at: 1000 + DOUBLE_CLICK_MS, x: 400, y: 300 }, 'helix', false)).toBeNull()
  })

  it('is not a click somewhere else', () => {
    expect(secondClickOn(first, { at: 1100, x: 400 + DOUBLE_CLICK_REACH + 1, y: 300 }, 'helix', false)).toBeNull()
  })

  it('is not the first click there has been', () => {
    expect(secondClickOn(null, soon, 'helix', false)).toBeNull()
  })

  // The first click opens the panel and the map moves to make room: what is
  // under the pointer by the second click is not what it was aimed at.
  it('is a click on anything at all, once the entity has moved from under the pointer', () => {
    expect(secondClickOn(first, soon, null, true)).toBe('helix')
    expect(secondClickOn(first, soon, 'delft', true)).toBe('helix')
  })

  // With the panel already open nothing moves, and a quick click on the
  // relation or the entity next door is a click on that.
  it('is not a click on something else while the entity is still where it was', () => {
    expect(secondClickOn(first, soon, null, false)).toBeNull()
    expect(secondClickOn(first, soon, 'delft', false)).toBeNull()
  })
})

/**
 * The library reports every change of view and not whose it was. The map goes
 * by this to tell a visitor's zoom or pan, after which the view is theirs and
 * is not fitted for them any more, from its own fits.
 */
describe('whose a change of view is', () => {
  const still = { pointer: 1, x: 0, y: 0, dragged: false }
  const dragging = { pointer: 1, x: 0, y: 0, dragged: true }

  // The page's clock starts at nought. Measured from a wheel that never turned,
  // the first moments of a page were "just after the wheel", and a map that
  // was drawn that quickly took its own first fit for the visitor's and never
  // fitted itself again.
  it('is not the visitor’s when they have touched nothing, however young the page is', () => {
    expect(isVisitors(null, null, 40)).toBe(false)
    expect(isVisitors(null, null, 5000)).toBe(false)
  })

  it('is theirs while they drag on the map', () => {
    expect(isVisitors(dragging, null, 5000)).toBe(true)
  })

  it('is not theirs for a press that has not travelled, which pans nothing', () => {
    expect(isVisitors(still, null, 5000)).toBe(false)
  })

  it('is theirs just after they turned the wheel, and not long after', () => {
    expect(isVisitors(null, 5000, 5100)).toBe(true)
    expect(isVisitors(null, 5000, 5400)).toBe(false)
  })
})
