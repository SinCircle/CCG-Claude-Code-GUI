import { normalize } from './claude'

// Only a successful user selection may set the next launch mode. A temporary
// plan transition or the UI's placeholder while connecting must not change it.
const modes = new Set(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'])

export function storedPermission(mode: string, cwd: string): string {
  if (mode === 'bypassPermissions' && cwd) return 'bypass:' + normalize(cwd)
  return modes.has(mode) ? mode : ''
}

export function launchPermission(value: string, cwd: string): string {
  if (cwd && value === 'bypass:' + normalize(cwd)) return 'bypassPermissions'
  return modes.has(value) ? value : ''
}
