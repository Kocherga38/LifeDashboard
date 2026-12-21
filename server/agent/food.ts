import { catalog } from '../../shared/catalog.js'
import type { Entry } from '../../shared/journals.js'
import type { Queryable } from '../database.js'

const normalize = (name: unknown) =>
  String(name ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// Only explicit aliases for the bundled reference foods. Do not fuzzy-match
// different fish, dairy products or mixed dishes to interchangeable nutrition.
const aliases: Record<string, string> = {
  'гречневая крупа сухая': 'Гречка, сухая',
  'сухая гречка': 'Гречка, сухая',
  'сырая гречка': 'Гречка, сухая',
  'вареная гречка': 'Гречка, варёная',
  'отварная гречка': 'Гречка, варёная',
  'гречка отварная': 'Гречка, варёная',
  'гречневая каша на воде': 'Гречка, варёная',
  'вареный рис': 'Рис белый длиннозёрный, варёный без соли',
  'отварной рис': 'Рис белый длиннозёрный, варёный без соли',
  'рис вареный': 'Рис белый длиннозёрный, варёный без соли',
  'рис басмати вареный': 'Рис белый длиннозёрный, варёный без соли',
  'вареный рис басмати': 'Рис белый длиннозёрный, варёный без соли',
  'тунец в собственном соку без жидкости': 'Тунец светлый, консервы в воде без жидкости',
  'тунец консервированный в воде без жидкости': 'Тунец светлый, консервы в воде без жидкости',
  'бананы': 'Банан',
  'яблоко': 'Яблоко с кожурой',
  'чеснок': 'Чеснок сырой',
  'огурец': 'Огурец с кожурой',
  'яйцо вареное': 'Яйцо вкрутую',
  'вареное яйцо': 'Яйцо вкрутую'
}
// For a consumed plain grain with no preparation specified, suggest a
// reference for cooked food; make that assumption visible in preview and log.
const assumed: Record<string, string> = {
  'гречка': 'Гречка, варёная',
  'гречневая каша': 'Гречка, варёная',
  'рис': 'Рис белый длиннозёрный, варёный без соли',
  'рис басмати': 'Рис белый длиннозёрный, варёный без соли'
}
function single(matches: Entry[]) {
  if (matches.length > 1) throw new Error('Несколько продуктов с таким именем. Уточни название.')
  return matches[0]
}
export async function matchFood(db: Queryable, name: string) {
  const personal: Entry[] = (
    await db.query("SELECT id,data FROM journal_entries WHERE kind='products'")
  ).rows.map((r) => ({ ...r.data, id: r.id }))
  const key = normalize(name)
  const find = (key: string) =>
    single(personal.filter((p) => normalize(p.name) === key)) ??
    single(catalog.filter((p) => normalize(p.name) === key))
  const exact = find(key)
  if (exact) return { product: exact, approximate: false }
  const candidate = Object.hasOwn(aliases, key) ? aliases[key] :
    Object.hasOwn(assumed, key) ? assumed[key] : undefined
  if (!candidate) return undefined
  const product = find(normalize(candidate))
  return product ? { product, approximate: true } : undefined
}
