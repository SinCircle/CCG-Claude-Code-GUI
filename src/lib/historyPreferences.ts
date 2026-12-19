import { normalize } from './claude'

export type HistoryMode = 'projects' | 'recents'
const key = 'cf:historyView'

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
