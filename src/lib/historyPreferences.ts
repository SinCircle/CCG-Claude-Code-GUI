import { SvelteSet } from 'svelte/reactivity'
import { normalize } from './claude'

export type HistoryMode = 'projects' | 'recents'
const key = 'cf:historyView'
// The other disclosure keys are absolute project paths.
export const pinGroup = '@pinned'
export const archiveGroup = '@archived'

export function readProjectOrder(raw: string | null): string[] {
  try {
    const paths: unknown = JSON.parse(raw || '[]')
    if (Array.isArray(paths))
      return [
        ...new Set(
          paths
            .filter((p): p is string => typeof p === 'string')
            .map(normalize)
            .filter(Boolean),
        ),
      ]
  } catch {
    // A damaged preference can be rebuilt from the next full history index.
  }
  return []
}

// Discovery order is newest first. A known project's position belongs to the
// user, even when every chat in it is pinned, archived or filtered out.
export function addProjects(order: string[], paths: Iterable<string>) {
  const known = new Set(order)
  const added: string[] = []
  for (const path of paths) {
    const key = normalize(path)
    if (!key || known.has(key)) continue
    added.push(key)
    known.add(key)
  }
  return added.length ? [...added, ...order] : order
}

export function moveProject(order: string[], from: string, to: string, after: boolean) {
  if (from === to || !order.includes(from) || !order.includes(to)) return order
  const next = order.filter((key) => key !== from)
  const at = next.indexOf(to) + Number(after)
  if (order[at] === from) return order
  next.splice(at, 0, from)
  return next
}

const defaultSidebarWidth = (viewport: number) => Math.max(244, Math.min(296, Math.round(viewport / 4)))

// A narrow window clamps the rendered width, never the saved preference.
export function historySize(
  viewport: number,
  drawer: boolean,
  normal: number,
  wide: boolean,
  search: number,
) {
  const available = Math.max(0, Math.min(640, viewport - (drawer ? 48 : 460)))
  // From 700 to 799px history floats, but settings still needs room beside
  // the same divider. Below 700px settings switches to its icon rail.
  const normalMax = drawer && viewport >= 700 ? Math.min(340, available) : available
  const min = Math.min(244, normalMax)
  const clamp = (value: number, limit: number) => Math.round(Math.max(min, Math.min(limit, value)))
  const base = clamp(normal || defaultSidebarWidth(viewport), normalMax)
  const expanded = search || Math.max(base + 96, Math.min(480, viewport * 0.36))
  return {
    min,
    max: wide ? available : normalMax,
    base,
    width: wide ? clamp(expanded, available) : base,
  }
}

export function isSavedSession(id: string) {
  return !!id && !id.startsWith('draft:')
}

export function readSessionIds(raw: string | null) {
  try {
    const ids: unknown = raw ? JSON.parse(raw) : null
    if (Array.isArray(ids))
      return ids.filter((id): id is string => typeof id === 'string' && isSavedSession(id))
  } catch {
    // Ignore an invalid preference without changing any session records.
  }
  return []
}

// History and the context menu can mount independently. Persist only CLI IDs,
// never a temporary draft ID, a copied title, or the session's timestamp.
function sessionIds(key: string) {
  const ids = new SvelteSet(
    readSessionIds(typeof localStorage === 'undefined' ? null : localStorage.getItem(key)),
  )
  function set(id: string, enabled: boolean) {
    if (!isSavedSession(id) || ids.has(id) === enabled) return
    if (enabled) ids.add(id)
    else ids.delete(id)
    try {
      localStorage.setItem(key, JSON.stringify([...ids]))
    } catch (error) {
      // A storage failure must not turn a successful send or deletion into a failure.
      console.warn('Could not persist history preference', key, error)
    }
  }
  return { ids, set }
}

export const { ids: pinnedSessions, set: setPinned } = sessionIds('cf:pinnedSessions')
export const { ids: archivedSessions, set: setArchived } = sessionIds('cf:archivedSessions')

// Only store preset keys. Each CLI connection reads the current files on disk.
const promptPrefix = 'cf:systemPrompts:'

export function readSystemPrompts(id: string): string[] {
  if (!isSavedSession(id)) return []
  try {
    const keys: unknown = JSON.parse(localStorage.getItem(promptPrefix + id) || '[]')
    if (Array.isArray(keys) && keys.every((k) => typeof k === 'string' && k.startsWith('user/')))
      return [...new Set<string>(keys)]
  } catch {
    // A damaged preference must not block access to the chat.
  }
  return []
}

export function saveSystemPrompts(id: string, keys: string[]) {
  if (!isSavedSession(id)) return
  const key = promptPrefix + id
  try {
    if (keys.length) localStorage.setItem(key, JSON.stringify(keys))
    else localStorage.removeItem(key)
  } catch (error) {
    console.warn('Could not persist system prompts', error)
  }
}

// Closed chats must not pick up a different file imported under the same name.
export function forgetSystemPrompt(key: string) {
  try {
    for (const entry of Object.keys(localStorage)) {
      if (!entry.startsWith(promptPrefix)) continue
      const id = entry.slice(promptPrefix.length)
      const keys = readSystemPrompts(id)
      const kept = keys.filter((item) => item !== key)
      if (kept.length !== keys.length) saveSystemPrompts(id, kept)
    }
  } catch (error) {
    console.warn('Could not clear system prompt preferences', error)
  }
}

export function readHistory(raw: string | null) {
  let mode: HistoryMode = 'projects'
  // Older preferences predate the archive. Start it closed without folding any projects.
  const collapsed = new Set([archiveGroup])
  try {
    const value = raw ? JSON.parse(raw) : null
    if (value?.mode === 'recents') mode = 'recents'
    if (value?.archiveExpanded === true) collapsed.delete(archiveGroup)
    if (Array.isArray(value?.collapsed)) {
      for (const path of value.collapsed)
        if (typeof path === 'string' && path) collapsed.add(normalize(path))
    }
  } catch {
    // A damaged preference should never prevent access to the transcript list.
  }
  return { mode, collapsed }
}

export function historyView() {
  return readHistory(localStorage.getItem(key))
}

export function rememberHistory(mode: HistoryMode, collapsed: Set<string>) {
  const archiveExpanded = !collapsed.has(archiveGroup)
  const folders = [...collapsed].filter((item) => item !== archiveGroup)
  localStorage.setItem(key, JSON.stringify({ mode, collapsed: folders, archiveExpanded }))
}
