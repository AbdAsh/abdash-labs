import { describe, it, expect, vi } from 'vitest'
// The worker's own source, as it is served. It is not a module: the service
// worker the build generates pulls it in with importScripts.
import source from '../public/take-over.js?raw'
import { SW_TAKEOVER } from './sw-register'

/* ════════════════════════════════════════════════════════════════════════
   The script runs inside a service worker, which no test runner here has. So
   it is given a stand-in for the one global it uses, `self`, and the two
   events it listens for are fired at it by hand.
   ═══════════════════════════════════════════════════════════════════════ */

interface Page {
  url: string
  navigate: (url: string) => Promise<unknown>
}

function worker(pages: Page[] = []) {
  const listeners = new Map<string, (event: { waitUntil: (work: Promise<unknown>) => void }) => void>()
  const self = {
    skipWaiting: vi.fn().mockResolvedValue(undefined),
    addEventListener: (type: string, listener: (event: { waitUntil: (work: Promise<unknown>) => void }) => void) => {
      listeners.set(type, listener)
    },
    clients: { matchAll: vi.fn(async (_options?: unknown) => pages) },
  }
  new Function('self', source as string)(self)

  /** Fires an event and resolves when everything the worker asked to be waited for is done. */
  const fire = async (type: 'install' | 'activate'): Promise<'done'> => {
    const waits: Promise<unknown>[] = []
    listeners.get(type)?.({ waitUntil: (work) => waits.push(work) })
    await Promise.all(waits)
    return 'done'
  }
  return { self, fire }
}

const page = (url: string, navigate: Page['navigate'] = vi.fn(async () => null)): Page => ({ url, navigate })

const soon = (ms: number) => new Promise<'still waiting'>((resolve) => setTimeout(() => resolve('still waiting'), ms))

describe('the service worker’s take-over', () => {
  it('is the file the build tells the generated worker to import', () => {
    expect(SW_TAKEOVER).toBe('take-over.js')
    expect(source).toContain('addEventListener')
  })

  it('does not wait for every PlaneMode tab to be closed before it takes over', async () => {
    const { self, fire } = worker()
    await fire('install')
    expect(self.skipWaiting).toHaveBeenCalledOnce()
  })

  it('reloads the pages it takes over, so none is left showing the build before', async () => {
    const first = page('https://labs.abdash.net/planemode/')
    const second = page('https://labs.abdash.net/planemode/?source=pwa')
    const { fire } = worker([first, second])

    await fire('activate')

    expect(first.navigate).toHaveBeenCalledWith('https://labs.abdash.net/planemode/')
    expect(second.navigate).toHaveBeenCalledWith('https://labs.abdash.net/planemode/?source=pwa')
  })

  it('reloads only pages that were under the worker before it, never one on its first visit', async () => {
    // Without `includeUncontrolled`, the browser lists the pages this worker
    // controls. At activation those are exactly the ones it inherited. A page
    // on its first visit has no worker yet and must not be reloaded under the
    // visitor: it is already the current build.
    const { self, fire } = worker([])
    await fire('activate')

    expect(self.clients.matchAll).toHaveBeenCalledOnce()
    const options = self.clients.matchAll.mock.calls[0]?.[0] as { type?: string; includeUncontrolled?: boolean }
    expect(options.type).toBe('window')
    expect(options.includeUncontrolled ?? false).toBe(false)
  })

  it('does not hold its own activation open for the reload', async () => {
    // The reload is a navigation, and a navigation is answered by this worker,
    // which answers nothing until it has finished activating. Waiting for the
    // reload inside the activation would be each waiting for the other.
    const never = new Promise<unknown>(() => {})
    const stuck = page('https://labs.abdash.net/planemode/', vi.fn(() => never))
    const { fire } = worker([stuck])

    await expect(Promise.race([fire('activate'), soon(200)])).resolves.toBe('done')
    expect(stuck.navigate).toHaveBeenCalled()
  })

  it('drops the fragment, so that the navigation is a reload and not a jump within the page', async () => {
    const at = page('https://labs.abdash.net/planemode/#about')
    const { fire } = worker([at])

    await fire('activate')

    expect(at.navigate).toHaveBeenCalledWith('https://labs.abdash.net/planemode/')
  })

  it('is not stopped by a page that will not be navigated', async () => {
    const refuses = page('https://labs.abdash.net/planemode/', vi.fn().mockRejectedValue(new TypeError('not this worker’s')))
    const throws = page('https://labs.abdash.net/planemode/', vi.fn(() => { throw new Error('gone') }))
    const fine = page('https://labs.abdash.net/planemode/')
    const { fire } = worker([refuses, throws, fine])

    await expect(fire('activate')).resolves.toBe('done')
    expect(fine.navigate).toHaveBeenCalled()
  })

  it('still activates when the browser will not say which pages it has', async () => {
    const { self, fire } = worker()
    self.clients.matchAll.mockRejectedValueOnce(new Error('no'))
    await expect(fire('activate')).resolves.toBe('done')
  })
})
