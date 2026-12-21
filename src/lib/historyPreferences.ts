import { SvelteSet } from 'svelte/reactivity'
import { normalize } from './claude'

export type HistoryMode = 'projects' | 'recents'
const key = 'cf:historyView'
const pinKey = 'cf:pinnedSessions'
// The other disclosure keys are absolute project paths.
export const pinGroup = '@pinned'

export function canPin(id: string) {
  return !!id && !id.startsWith('draft:')
}

export function readPins(raw: string | null) {
  try {
    const ids: unknown = raw ? JSON.parse(raw) : null
    if (Array.isArray(ids)) return ids.filter((id): id is string => typeof id === 'string' && canPin(id))
  } catch {
    // Ignore an invalid preference without changing any session records.
  }
  return []
}

// History and the context menu can mount independently. Persist only CLI IDs,
// never a temporary draft ID, a copied title, or the session's timestamp.
export const pinnedSessions = new SvelteSet(
  readPins(typeof localStorage === 'undefined' ? null : localStorage.getItem(pinKey)),
)

export function setPinned(id: string, pinned: boolean) {
  if (!canPin(id) || pinnedSessions.has(id) === pinned) return
  if (pinned) pinnedSessions.add(id)
  else pinnedSessions.delete(id)
  localStorage.setItem(pinKey, JSON.stringify([...pinnedSessions]))
}

export function readHistory(raw: string | null) {
  let mode: HistoryMode = 'projects'
  const collapsed = new Set<string>()
  try {
    const value = raw ? JSON.parse(raw) : null
    if (value?.mode === 'recents') mode = 'recents'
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
  localStorage.setItem(key, JSON.stringify({ mode, collapsed: [...collapsed] }))
}
