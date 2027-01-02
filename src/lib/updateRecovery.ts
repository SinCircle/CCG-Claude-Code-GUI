import { invoke } from '@tauri-apps/api/core'
import { version } from '../../package.json'

// Store only the identity of a running turn and its connection preferences.
// The native updater passes the matching random key to its child, never on
// the command line. Neither half on its own can start a turn.
const storageKey = 'cf:ccgUpdateRecovery'
export type UpdateTask = {
  id: string
  cwd: string
  checkpoint: string
  permission: string
  model: string
  effort: string
}

export function stageUpdateTasks(target: string, tasks: UpdateTask[]) {
  const key = crypto.randomUUID()
  localStorage.setItem(storageKey, JSON.stringify({ key, target, tasks }))
  return key
}

export function clearUpdateTasks() {
  try {
    localStorage.removeItem(storageKey)
  } catch {
    // A failed restart cannot pass the matching native key to another launch.
  }
}

export async function takeUpdateTasks(): Promise<UpdateTask[]> {
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return []
    localStorage.removeItem(storageKey)
    const key = await invoke<string | null>('take_update_recovery_key')
    if (!key) return []
    const record = JSON.parse(raw)
    if (record?.key !== key || record.target !== version || !Array.isArray(record.tasks)) return []
    const seen = new Set<string>()
    return record.tasks.filter((task: UpdateTask) => {
      if (
        !task?.id ||
        !task.cwd ||
        !task.checkpoint ||
        ![task.id, task.cwd, task.checkpoint, task.permission, task.model, task.effort].every(
          (value) => typeof value === 'string',
        ) ||
        seen.has(task.id)
      )
        return false
      seen.add(task.id)
      return true
    })
  } catch {
    // An unavailable profile or an older updater must not block ordinary startup.
    return []
  }
}
