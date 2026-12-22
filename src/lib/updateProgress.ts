import { Channel, invoke } from '@tauri-apps/api/core'

export type UpdateProgress = {
  stage: 'checking' | 'downloading' | 'verifying' | 'installing' | 'updating'
  received?: number | null
  total?: number | null
  percent?: number | null
}

// Each updater serializes its own requests. Keep the channel scoped to one
// invocation so late IPC messages cannot overwrite a retry or its result.
export async function invokeUpdate<T>(
  owner: { progress: UpdateProgress | undefined },
  command: 'download_ccg_update' | 'install_cli' | 'update_cli',
  args?: Record<string, unknown>,
) {
  const progress = new Channel<UpdateProgress>((value) => (owner.progress = value))
  owner.progress = { stage: 'checking' }
  try {
    return await invoke<T>(command, { ...args, progress })
  } finally {
    progress.onmessage = () => {}
    owner.progress = undefined
  }
}
