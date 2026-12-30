import { writeTool } from './fold/streamPath'

// New tools (including MCP calls) execute by default. Native edits, generated
// checklists and prompts for the user have no separate execution to time.
const untimed = new Set([
  'TodoWrite',
  'TaskCreate',
  'TaskUpdate',
  'AskUserQuestion',
  'EnterPlanMode',
  'ExitPlanMode',
  'StructuredOutput',
])

export function timedTool(name: string) {
  return !writeTool(name) && !untimed.has(name)
}

export function toolElapsed(started: number, now: number) {
  return now - started >= 8000 ? elapsedLabel({ started }, now) : ''
}

// A CLI duration is a lower bound while running and final once stopped.
export function elapsedLabel(
  task?: { started?: number; duration_ms?: number; usage?: { duration_ms?: number } },
  now?: number,
) {
  if (!task) return ''
  const reported = task.usage?.duration_ms ?? task.duration_ms
  const measured = now != null && task.started != null ? now - task.started : undefined
  if (reported == null && measured == null) return ''
  const seconds = Math.floor(Math.max(0, measured ?? 0, reported ?? 0) / 1000)
  return elapsedSeconds(seconds)
}

export function elapsedSeconds(seconds: number) {
  if (!Number.isFinite(seconds)) return ''
  if (seconds < 1) return '<1s'
  if (seconds < 60) return seconds + 's'
  return Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
}
