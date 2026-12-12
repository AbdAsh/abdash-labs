import { describe, it, expect } from 'vitest'
import { workerProblems } from '../check-worker.mjs'

// The start of the worker as the build writes it today, shortened to the part the check reads.
const BUILT =
  'define(["./workbox-2fbc6a65"],function(s){"use strict";importScripts("take-over.js"),' +
  'self.addEventListener("message",s=>{s.data&&"SKIP_WAITING"===s.data.type&&self.skipWaiting()}),' +
  's.precacheAndRoute([{url:"index.html",revision:"7aec191e"},{url:"assets/index-PA3KzCMe.js",revision:null}],{})})'

const all = () => true

describe('the check on the built service worker', () => {
  it('passes the worker the build makes', () => {
    expect(workerProblems(BUILT, all)).toEqual([])
  })

  it('stops a worker that does not import the take-over script', () => {
    const without = BUILT.replace('importScripts("take-over.js"),', '')
    expect(workerProblems(without, all)).toEqual([expect.stringContaining('does not import take-over.js')])
  })

  it('stops a build the script itself is missing from', () => {
    expect(workerProblems(BUILT, (file) => file !== 'take-over.js')).toEqual([
      expect.stringContaining('not in the build output'),
    ])
  })

  it('stops a build that lists the script among the files to cache', () => {
    const listed = BUILT.replace('{url:"index.html"', '{url:"take-over.js",revision:"abc"},{url:"index.html"')
    expect(workerProblems(listed, all)).toEqual([expect.stringContaining('precache list')])
  })
})
