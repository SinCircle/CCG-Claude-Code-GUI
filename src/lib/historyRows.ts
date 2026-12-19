import { normalize, type Session } from './claude'

const threeDays = 72 * 60 * 60 * 1000

// Keep the CLI's recency order within both lists and within each folder.
// A project is old only if all of its conversations are old.
export function historyRows(
  rows: Session[],
  now: number,
  keep: (id: string) => boolean,
  searching = false,
) {
  const split = () => ({ recent: [] as Session[], older: [] as Session[] })
  const all = split()
  const projects = new Map<string, ReturnType<typeof split> & { key: string; cwd: string }>()
  for (const row of rows) {
    const key = normalize(row.cwd)
    if (!projects.has(key)) projects.set(key, { key, cwd: row.cwd, ...split() })
    const period =
      !searching && row.updated > 0 && now - row.updated > threeDays && !keep(row.id)
        ? 'older'
        : 'recent'
    all[period].push(row)
    projects.get(key)![period].push(row)
  }
  const groups = [...projects.values()]
  return {
    all,
    recent: groups.filter((g) => g.recent.length),
    older: groups.filter((g) => !g.recent.length),
  }
}

// A single disclosure owns both the overflow of recent items and the older
// items. Keep active rows above it without repeating them when opened.
export function historyPage<T>(
  recent: T[],
  older: T[],
  preview: number,
  keep: (row: T) => boolean,
  limit: number,
) {
  const visible = recent.slice(0, preview)
  const extra: T[] = []
  let count = 0
  for (let i = preview; i < recent.length; i++) {
    const row = recent[i]
    if (keep(row)) visible.push(row)
    else {
      count++
      if (extra.length < limit) extra.push(row)
    }
  }
  if (extra.length < limit) extra.push(...older.slice(0, limit - extra.length))
  return { visible, extra, count: count + older.length }
}
