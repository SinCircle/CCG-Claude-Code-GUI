import { normalize } from './claude'

// A display snapshot never grants permissions. In particular it cannot
// establish consent for bypass, even if the CLI reported it as active.
const modes = new Set(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'])
const selectionKey = 'globalPermission'
type Read = (key: string) => string
type Write = (key: string, value: string) => void

export function globalBypassConfirmed(load: Read) {
  return load(selectionKey) === 'bypassPermissions'
}

export function projectPermission(cwd: string, load: Read, current?: string) {
  if (!cwd) return ''
  // Carry a live mode into a new chat, but require stored consent for bypass.
  if (current && modes.has(current)) return current
  const choice = load(selectionKey)
  if (choice) return modes.has(choice) || choice === 'bypassPermissions' ? choice : ''

  // Before the first global choice, honor old bypass confirmations only in
  // their original directory. Never write back a value inferred at startup.
  const path = normalize(cwd)
  const local = load('permission:' + path)
  const last = load('lastPermission')
  if (path && (local || last) === 'bypass:' + path) return 'bypassPermissions'
  if (modes.has(last)) return last
  return modes.has(local) ? local : ''
}

// Only an explicit selection acknowledged by the CLI reaches this path.
export function rememberPermission(mode: string, cwd: string, save: Write) {
  if (cwd && (modes.has(mode) || mode === 'bypassPermissions')) save(selectionKey, mode)
}

// Only a manual choice can supply --effort on a future launch. Never promote
// the toolbar snapshot, an inferred default or an effective CLI limit.
export function projectEffort(cwd: string, load: Read) {
  const value = cwd && load('effort:' + normalize(cwd))
  return ['low', 'medium', 'high', 'xhigh', 'max'].includes(value) ? value : ''
}

export function rememberEffort(cwd: string, level: string, save: Write) {
  try {
    if (cwd) save('effort:' + normalize(cwd), level)
  } catch {
    // The CLI has accepted the choice even if local storage is full.
  }
}

export type Toolbar = { permission: string; model: string; effort: string }
export function readToolbar(cwd: string, load: Read): Toolbar | undefined {
  try {
    const data = JSON.parse(load('toolbar:' + normalize(cwd)) || 'null')
    if (data && typeof data.model === 'string' && typeof data.effort === 'string')
      return {
        permission: modes.has(data.permission) ? data.permission : '',
        model: data.model,
        effort: data.effort,
      }
  } catch {
    /* Ignore a stale display cache. */
  }
}
