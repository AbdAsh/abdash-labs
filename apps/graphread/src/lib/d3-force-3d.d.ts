/**
 * d3-force-3d is the engine react-force-graph runs its simulation on, and it
 * ships no types. Only the layout test imports it by name (to run the same
 * simulation without a canvas), so this says no more than that it exists.
 */
declare module 'd3-force-3d' {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  export const forceSimulation: any
  export const forceLink: any
  export const forceManyBody: any
  export const forceCenter: any
}
