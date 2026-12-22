import { SvelteSet } from 'svelte/reactivity'
import { normalize } from './claude'

export type HistoryMode = 'projects' | 'recents'
const key = 'cf:historyView'
// The other disclosure keys are absolute project paths.
export const pinGroup = '@pinned'
export const archiveGroup = '@archived'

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
