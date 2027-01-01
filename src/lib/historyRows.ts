import { normalize, type Session } from './claude'

const threeDays = 72 * 60 * 60 * 1000

// The session index is already newest first. Ignore the history sidebar's
// filter so switching projects also works in a project-scoped view.
export function recentProjects(rows: Session[], current: string, archived: ReadonlySet<string>) {
  const seen = new Set([normalize(current)])
  const paths: string[] = []
  for (const { id, cwd } of rows) {
    if (!cwd || archived.has(id)) continue
    const key = normalize(cwd)
    if (seen.has(key)) continue
    seen.add(key)
    paths.push(cwd)
    if (paths.length === 5) break
  }
  return paths
}

// Keep the CLI's recency order within both lists and within each folder.
export function historyRows(
  rows: Session[],
  now: number,
  keep: (id: string) => boolean,
  searching = false,
  pins?: ReadonlySet<string>,
) {
  const split = () => ({ recent: [] as Session[], older: [] as Session[] })
  const all = split()
  const matches = new Map<string, Session>()
  const projects = new Map<string, ReturnType<typeof split> & { key: string; cwd: string }>()
  for (const row of rows) {
    const key = normalize(row.cwd)
    // Preserve project order even if its newest session is pinned.
    if (!projects.has(key)) projects.set(key, { key, cwd: row.cwd, ...split() })
    if (pins?.has(row.id)) {
      matches.set(row.id, row)
      continue
    }
    const period =
      !searching && row.updated > 0 && now - row.updated > threeDays && !keep(row.id)
        ? 'older'
        : 'recent'
    all[period].push(row)
    projects.get(key)![period].push(row)
  }
  const groups = [...projects.values()]
  // Resolve against the current search/scope only. A missing session may be
  // outside this view, so never prune the saved IDs while building the list.
  const pinned: Session[] = []
  for (const id of pins ?? []) {
    const row = matches.get(id)
    if (row) pinned.push(row)
  }
  return {
    all,
    pinned: pinned.reverse(),
    recent: groups.filter((g) => g.recent.length),
    older: groups.filter((g) => !g.recent.length && g.older.length),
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

// Keep active rows reachable when collapsed, but don't let them jump ahead
// of earlier rows as more of a project or the project list becomes visible.
function orderedPage<T>(page: ReturnType<typeof historyPage<T>>, compare: (a: T, b: T) => number) {
  if (!page.extra.length) return page
  const rows = [...page.visible, ...page.extra].sort(compare)
  const end = page.visible.length
  return { visible: rows.slice(0, end), extra: rows.slice(end), count: page.count }
}

type Project = ReturnType<typeof historyRows>['recent'][number]

export function projectPage(
  dates: ReturnType<typeof historyRows>,
  order: string[],
  empty: string[],
  keep: (id: string) => boolean,
  limit: number,
) {
  const ranks = new Map(order.map((key, i) => [key, i]))
  const rank = (g: Project) => (g.key ? (ranks.get(g.key) ?? -1) : order.length)
  const compare = (a: Project, b: Project) => rank(a) - rank(b)
  const groups = [...dates.recent, ...dates.older]
  for (const cwd of empty) groups.push({ key: normalize(cwd), cwd, recent: [], older: [] })
  groups.sort(compare)
  // Only fold an inactive tail. Moving an older folder above a recent one
  // must stick, even after closing "Show more projects".
  let end = groups.length
  while (end && !groups[end - 1].recent.length && groups[end - 1].older.length) end--
  const active = (g: Project) => g.recent.some((row) => keep(row.id))
  return orderedPage(historyPage(groups.slice(0, end), groups.slice(end), 30, active, limit), compare)
}

export function projectChats(
  group: Project,
  preview: number,
  keep: (id: string) => boolean,
  limit: number,
) {
  const { recent, older } = group
  const page = historyPage(
    recent.length ? recent : older,
    recent.length ? older : [],
    preview,
    (s) => keep(s.id),
    limit,
  )
  return orderedPage(page, (a, b) => b.updated - a.updated)
}
