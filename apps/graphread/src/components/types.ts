import type { EntityType } from '../lib/validate'

/**
 * One colour per entity type. The values are design tokens, defined once per
 * theme in index.css (--type-person and so on), so a dot in the filter bar and
 * a node on the canvas agree in the light theme and in the dark one.
 *
 * In markup, use this: the browser resolves it and follows the theme by itself.
 * The canvas cannot do that; GraphView reads the same tokens when it draws.
 */
export const typeColor = (type: EntityType): string => `var(--type-${type})`

export const TYPE_LABELS: Record<EntityType, string> = {
  person: 'People',
  organization: 'Organizations',
  place: 'Places',
  concept: 'Concepts',
  event: 'Events',
  artifact: 'Artifacts',
  date: 'Dates',
}
