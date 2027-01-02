import { inlineContent, promptBlocks } from './inlineImages'
import { imagePaths, restoredImageNames } from './imageNames'

export type Lang = 'zh' | 'en'
export type Session = {
  id: string
  cwd: string
  updated: number
  title: string
  named?: boolean
  branch?: string
  entrypoint?: string
}
export type Launch = { mode: 'global' | 'new' | 'continue' | 'resume'; cwd: string; id?: string }
export type Model = {
  value: string
  displayName: string
  resolvedModel?: string
  supportsEffort?: boolean
  supportedEffortLevels?: string[]
}
export type Attachment = { name: string; path?: string; data?: string; originalName?: string }
export type Prompt = { text: string; files: Attachment[]; literal?: number[] }

// Qualifiers belong to the CLI model ID, not the label shown in the picker.
export function modelName(value: string) {
  return value.slice(value.lastIndexOf('/') + 1).trim() || value
}

export function resolvedName(value: string) {
  return modelName(value).replace(
    /^claude-([a-z]+)-(\d+)-(\d+)(?:-\d+)?(\[1m\])?$/i,
    (_, family, major, minor, large) =>
      family.charAt(0).toUpperCase() +
      family.slice(1) +
      ' ' +
      major +
      '.' +
      minor +
      (large ? ' 1M' : ''),
  )
}

// Keep distinct providers and dated versions distinguishable in a single list.
export function modelLabels(entries: Map<string, string>) {
  const labels = new Map<string, string>()
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const [id, name] of entries) {
    const label = resolvedName(name || id)
    if (seen.has(label)) duplicates.add(label)
    seen.add(label)
    labels.set(id, label)
  }
  for (const [id, label] of labels) if (duplicates.has(label)) labels.set(id, id)
  return labels
}

// The same Skill payload is synthetic in the CLI stream and meta on disk.
// Classify the envelope, never a title or phrase the user can also type.
export function internalPrompt(event: any): boolean {
  return !!(event?.isSynthetic || event?.isMeta || event?.isCompactSummary)
}

export function isInterruptMarker(text: unknown) {
  return (
    typeof text === 'string' && /^\[Request interrupted by user(?: for tool use)?\]$/i.test(text.trim())
  )
}

export function commandText(text: string): string {
  const cmd = text.match(
    /^\s*(?:<command-message>[\s\S]*?<\/command-message>\s*)?<command-name>(.*?)<\/command-name>/,
  )
  if (!cmd) return text
  return (cmd[1] + ' ' + (text.match(/<command-args>([\s\S]*)<\/command-args>/)?.[1] || '')).trim()
}

// Read only the user's input. A transcript entry may also contain tool results.
export function editablePrompt(message: any, lang: Lang): Prompt {
  if (internalPrompt(message)) return { text: '', files: [] }
  const content = message?.message?.content
  if (typeof content === 'string') return { text: commandText(content), files: [] }
  const { text, images } = promptBlocks(Array.isArray(content) ? content : [])
  const names = restoredImageNames(message, images.length)
  const paths = imagePaths.get(message)
  const files = images.map((data, i) => {
    const path = paths?.[i]
    if (path) return { name: basename(path), path, data }
    const originalName = names?.[i]
    return originalName
      ? { name: originalName, originalName, data }
      : { name: (lang === 'zh' ? '图片 ' : 'Image ') + (i + 1), data }
  })
  return { text: commandText(text), files }
}
export const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path
export const newId = () => crypto.randomUUID()
export const subtaskCommand = /^\/subtask(?:\s+|$)/i
const reportPrefix = 'CCG /subtask result: '
export function subtaskNote(title: string, output: string) {
  return reportPrefix + title.replace(/\s+/g, ' ') + '\n' + output
}
export function readSubtaskNote(text: string) {
  const note = text.replace(/^\[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT\]\r?\n/, '')
  if (!note.startsWith(reportPrefix)) return
  const end = note.indexOf('\n')
  if (end <= reportPrefix.length) return
  return { text: note.slice(reportPrefix.length, end).trim(), output: note.slice(end + 1) }
}
export function messageFor({ text, files, literal }: Prompt, id: string, session: string, steer = false) {
  const paths = files
    .filter((f) => !f.data && f.path)
    .map((f) => '@' + JSON.stringify(f.path).replaceAll('\\\\', '\\'))
  const full = [...paths, text].filter(Boolean).join('\n')
  const content = inlineContent(
    full,
    files.filter((file) => file.data),
    literal?.map((at) => at + full.length - text.length),
  )
  return {
    type: 'user',
    message: { role: 'user', content },
    uuid: id,
    ...(steer ? { priority: 'next' } : {}),
    parent_tool_use_id: null,
    session_id: session,
  }
}

// Modern results identify the submitted prompts they answer. A background
// turn can report zero queued turns without answering any user prompt.
function answeredIds(
  result: any,
  pending: Map<string, Prompt>,
  waiting?: ReadonlyMap<string, unknown>,
): Iterable<string> {
  if (Array.isArray(result.user_message_uuids) && result.user_message_uuids.length)
    return result.user_message_uuids
  if (result.user_message_uuid) return [result.user_message_uuid]
  if ('queued_turn_count' in result || 'user_message_uuids' in result || 'user_message_uuid' in result)
    return []
  // Legacy CLIs have neither queue metadata nor per-prompt receipts.
  // An insert interrupts only the old turn. Its waiting prompts still need a reply.
  if (waiting) return [...pending.keys()].filter((id) => !waiting.has(id))
  return pending.keys()
}

export function takeAnswered(
  pending: Map<string, Prompt>,
  result: any,
  waiting?: ReadonlyMap<string, unknown>,
) {
  const answered: Prompt[] = []
  for (const id of answeredIds(result, pending, waiting)) {
    const prompt = pending.get(id)
    if (prompt) answered.push(prompt)
    pending.delete(id)
  }
  return answered
}
export function respond(
  request: any,
  allowed: boolean,
  answers?: Record<string, string>,
  reason?: string,
  remember = false,
) {
  const req = request.request
  const updatedInput = answers ? { ...req.input, answers } : req.input
  const mods =
    remember && Array.isArray(req.permission_suggestions)
      ? req.permission_suggestions.filter(
          (s: any) => s.type === 'addRules' && s.destination === 'session' && s.behavior === 'allow',
        )
      : []
  const response = allowed
    ? { behavior: 'allow', updatedInput, ...(mods.length ? { updatedPermissions: mods } : {}) }
    : { behavior: 'deny', message: reason || 'User declined this request.' }
  return {
    type: 'control_response',
    response: { request_id: request.request_id, subtype: 'success', response },
  }
}
export const normalize = (path: string) => path.replaceAll('\\', '/').replace(/\/$/, '').toLowerCase()
export function search(list: Session[], query: string) {
  const words = query.toLowerCase().trim().split(/\s+/)
  return list.filter((s) =>
    words.every((w) =>
      (s.title + '\n' + s.cwd + '\n' + (s.branch || '') + '\n' + s.id).toLowerCase().includes(w),
    ),
  )
}
export const count = (n: number) =>
  n >= 1000000 ? (n / 1000000).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n)
