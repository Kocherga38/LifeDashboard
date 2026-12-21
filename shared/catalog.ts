import foods from './usda.json' with { type: 'json' }
import type { Entry } from './journals.js'
export const catalog: Entry[] = foods.map((food, i) => ({ ...food, id: 'usda-' + i }))
export function uniqueProducts(entries: Entry[]) {
  const named = new Map<string, Entry[]>()
  for (const entry of entries) {
    const name = String(entry.name)
    const group = named.get(name) ?? []
    group.push(entry)
    named.set(name, group)
  }
  return [
    ...entries.filter((e) => named.get(String(e.name))?.length === 1),
    ...catalog.filter((c) => !named.has(String(c.name)))
  ]
}
