// Health Canada DRI, adults 19–30. UL only when it applies to the measured form.
export type Measure = {
  key: string
  label: string
  unit: string
  male?: number
  female?: number
  basis?: 'RDA' | 'AI'
  ul?: number
}
function measure(
  key: string,
  label: string,
  unit: string,
  male?: number,
  female = male,
  ul?: number,
  basis: Measure['basis'] = 'RDA'
): Measure {
  return { key, label, unit, male, female, ul, basis }
}
const ug = 'мкг',
  mg = 'мг'
export const measures: Measure[] = [
  measure('kcal', 'Энергия', 'ккал'),
  measure('protein', 'Белки', 'г', 56, 46),
  measure('fat', 'Жиры', 'г'),
  measure('carbs', 'Углеводы', 'г'),
  measure('fiber', 'Клетчатка', 'г', 38, 25, undefined, 'AI'),
  measure('a', 'Витамин A · RAE', ug, 900, 700),
  measure('c', 'Витамин C', mg, 90, 75, 2000),
  measure('d', 'Витамин D', ug, 15, 15, 100),
  measure('e', 'Витамин E · α-токоферол', mg, 15),
  measure('vitK', 'Витамин K₁', ug, 120, 90, undefined, 'AI'),
  measure('b1', 'B₁ · тиамин', mg, 1.2, 1.1),
  measure('b2', 'B₂ · рибофлавин', mg, 1.3, 1.1),
  measure('b6', 'Витамин B₆', mg, 1.3, 1.3, 100),
  measure('b12', 'Витамин B₁₂', ug, 2.4),
  measure('folate', 'Фолат · DFE', ug, 400),
  measure('choline', 'Холин', mg, 550, 425, 3500, 'AI'),
  measure('ca', 'Кальций', mg, 1000, 1000, 2500),
  measure('mg', 'Магний', mg, 400, 310),
  measure('k', 'Калий', mg, 3400, 2600, undefined, 'AI'),
  measure('p', 'Фосфор', mg, 700, 700, 4000),
  measure('na', 'Натрий', mg, 1500, 1500, undefined, 'AI'),
  measure('fe', 'Железо', mg, 8, 18, 45),
  measure('zn', 'Цинк', mg, 11, 8, 40),
  measure('cu', 'Медь', mg, 0.9, 0.9, 10),
  measure('mn', 'Марганец', mg, 2.3, 1.8, 11, 'AI'),
  measure('iodine', 'Йод', ug, 150, 150, 1100),
  measure('se', 'Селен', ug, 55, 55, 400),
  measure('ala', 'Омега-3 · АЛК', 'г', 1.6, 1.1, undefined, 'AI'),
  measure('la', 'Омега-6 · ЛК', 'г', 17, 12, undefined, 'AI')
]
export const extras = measures.slice(5)
export type Preferences = {
  profile: 'manual' | 'male' | 'female'
  days: number
  windows: Record<string, number>
  targets: Record<string, number>
}
export const defaults: Preferences = { profile: 'manual', days: 7, windows: {}, targets: {} }
function isPeriod(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 366
}
export function preferences(raw: unknown): Preferences {
  const { profile, days, windows, targets } = (raw ?? {}) as Preferences
  if (
    !['manual', 'male', 'female'].includes(profile) ||
    typeof profile !== 'string' ||
    !isPeriod(days)
  )
    throw new Error('Проверь профиль и период от 1 до 366 дней.')
  for (const record of [windows, targets]) {
    if (!record || typeof record !== 'object' || Array.isArray(record))
      throw new Error('Проверь настройки.')
    for (const [key, n] of Object.entries(record)) {
      if (
        !measures.some((m) => m.key === key) ||
        (record === windows ? !isPeriod(n) : typeof n !== 'number' || !(n > 0 && n <= 1e7))
      )
        throw new Error('Проверь ориентир и длину периода.')
    }
  }
  return { profile, days, windows, targets }
}
type Food = Record<string, unknown>
export function validateComposition(input: Food) {
  const out: Food = {}
  for (const { key, unit } of extras) {
    const value = input[key]
    if (value == null || value === '') continue
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > ({ г: 100, мг: 100000, мкг: 1e8 } as Record<string, number>)[unit]
    )
      throw new Error('Проверь значение и единицу измерения нутриента.')
    out[key] = value
  }
  if (input.source !== undefined) {
    if (typeof input.source !== 'string' || input.source.length > 500)
      throw new Error('Проверь источник.')
    out.source = input.source.trim()
  }
  return out
}
export function portion(row: Food, key: string): number | null {
  const n = row[key]
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  return row.mode === 'manual' ? n : typeof row.grams === 'number' ? (n * row.grams) / 100 : null
}
export function dayOffset(day: string, offset: number) {
  return new Date(Date.parse(day + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10)
}
export function dailyIndex(rows: Food[]) {
  const days = new Map<string, Food[]>()
  for (const row of rows) {
    if (typeof row.date !== 'string') continue
    const list = days.get(row.date) ?? []
    list.push(row)
    days.set(row.date, list)
  }
  return days
}
export function analyze(
  index: ReturnType<typeof dailyIndex>,
  end: string,
  m: Measure,
  prefs: Preferences,
  goals: Record<string, number> = {}
) {
  const count = prefs.windows[m.key] ?? prefs.days
  const profile = prefs.profile
  const custom = prefs.targets[m.key] || goals[m.key]
  const target = custom || (profile === 'manual' ? undefined : m[profile])
  const ul = profile === 'manual' ? undefined : m.ul
  const history = Array.from({ length: count }, (_, i) => {
    const date = dayOffset(end, i + 1 - count)
    const entries = index.get(date) ?? []
    const known = entries.map((r) => portion(r, m.key)).filter((x) => x !== null)
    const sum = known.length ? Number(known.reduce((a, b) => a + b, 0).toPrecision(13)) : null
    return {
      date,
      sum,
      known: known.length,
      total: entries.length,
      complete: known.length > 0 && known.length === entries.length,
      high: ul !== undefined && sum !== null && sum > ul
    }
  })
  const observed = history.filter((h) => h.sum !== null)
  const total = observed.reduce((n, h) => n + h.sum!, 0)
  const complete = history.every((h) => h.complete)
  return {
    history,
    target,
    ul,
    basis: custom ? 'Личный' : target ? m.basis : undefined,
    total: observed.length ? total : null,
    observed: observed.length,
    complete,
    average: observed.length ? total / observed.length : null,
    percent: target && observed.length ? (total / (target * count)) * 100 : null,
    high: history.filter((h) => h.high)
  }
}
