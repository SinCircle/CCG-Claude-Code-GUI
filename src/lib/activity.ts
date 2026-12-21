import { agentLabel, isAgent, isWorkflow, taskRunning } from './agents'
import type { ChecklistItem } from './checklist'
import type { Lang } from './claude'
import type { Job, JobIndex } from './jobs'

export const categories = ['agents', 'workflows', 'tasks', 'commands', 'monitor', 'question'] as const
export type Category = (typeof categories)[number]
export type Activity = {
  key: string
  name?: string
  category: Category
  detail: string
  target?: string
  checklistId?: string
  toolUseId?: string
}
export type LiveCaption = { item: { toolUseId?: string }; label: string }
export type CaptionReader = () => LiveCaption | undefined
export type FollowCaption = (read: CaptionReader) => () => void

// Some CLI snapshots put the shell source itself in "description". Keep raw
// commands, paths, output and side questions out of the transcript footer.
function firstLine(value: unknown) {
  return typeof value === 'string' ? value.trim().split(/\r?\n/, 1)[0].replace(/\s+/g, ' ') : ''
}
function description(value: unknown, command?: string) {
  const text = firstLine(value)
  if (
    !text ||
    text === firstLine(command) ||
    /[\\/|<>{}$;&\x60]|(?:^|\s)--?[a-z]/i.test(text) ||
    /^(?:bash|cd|cmd|echo|git|node|npm|npx|pnpm|powershell|pwsh|python3?|sh|yarn)(?:\.exe)?\s/i.test(
      text,
    )
  )
    return ''
  const chars = Array.from(text)
  return chars.length > 72 ? chars.slice(0, 71).join('') + '…' : text
}

// The same command can be shown as the current action and as a background
// job. Only the repeated text is redundant. Keep its target and its count.
export function activityDetail(row: Activity, current?: LiveCaption) {
  if (
    row.category === 'commands' &&
    row.toolUseId &&
    row.toolUseId === current?.item.toolUseId &&
    row.detail === description(current.label)
  )
    return ''
  return row.detail
}

export function sessionActivity(
  tasks: Record<string, any>,
  jobs: readonly Job[],
  checklist: readonly ChecklistItem[],
  sidePending: string,
  index?: JobIndex,
  lang: Lang = 'en',
): Activity[] {
  const rows: Activity[] = []
  for (const [id, task] of Object.entries(tasks)) {
    if (!taskRunning(task)) continue
    const category = isWorkflow(task) ? 'workflows' : isAgent(task) ? 'agents' : null
    if (!category) continue
    const agent = category === 'agents' ? index?.agent(task, lang) : undefined
    const subject =
      category === 'agents'
        ? description(
            agentLabel(agent?.title, task.ccgAgentTitle, task.task_description, task.description),
          )
        : description(task.description)
    const name =
      category === 'agents' ? agentLabel(agent?.name, task.agent_name, task.name, subject) : undefined
    const changed =
      category === 'agents' && task.ccgAgentTitle && task.description !== task.ccgAgentTitle
        ? description(agentLabel(task.description))
        : ''
    const step =
      description(agentLabel(agent?.action)) || description(agentLabel(task.summary)) || changed
    const work =
      step ||
      (agent?.tool && !agent.tool.startsWith('mcp__')
        ? agent.tool + (subject && subject !== name ? ' · ' + subject : '')
        : subject)
    rows.push({
      key: category + ':' + id,
      category,
      name: name || undefined,
      detail: work !== name ? work : '',
      target: id,
    })
  }
  for (const item of checklist) {
    if (item.status === 'completed') continue
    rows.push({
      key: 'checklist:' + item.id,
      category: 'tasks',
      checklistId: item.id,
      detail:
        (item.status === 'in_progress' && description(item.activeForm)) || description(item.subject),
    })
  }
  // Monitor and Bash can both be local_bash. JobIndex resolves the tool ID
  // and excludes agents and workflow members before we split these rows.
  for (const job of jobs) {
    if (!job.live || job.state !== 'running' || !tasks[job.id] || !taskRunning(tasks[job.id])) continue
    rows.push({
      key: 'job:' + job.id,
      category: job.monitor ? 'monitor' : job.shell ? 'commands' : 'tasks',
      detail: description(job.title, job.command || tasks[job.id].command),
      target: job.id,
      toolUseId: tasks[job.id].tool_use_id,
    })
  }
  if (sidePending) rows.push({ key: 'question', category: 'question', detail: '' })
  return rows
}

// Each item earns its own delay, even if another job of the same type is
// already visible. Retain the exact array across token and usage updates.
export class ActivityList {
  private deadlines = new Map<string, number>()
  private holdUntil = 0
  rows: readonly Activity[] = []
  update(source: readonly Activity[], now: number) {
    const keys = new Set(source.map((row) => row.key))
    for (const key of this.deadlines.keys()) if (!keys.has(key)) this.deadlines.delete(key)
    let wake = Infinity
    const rows = source.filter(({ key }) => {
      const deadline = this.deadlines.get(key) ?? now + 120
      this.deadlines.set(key, deadline)
      if (deadline <= now) return true
      wake = Math.min(wake, deadline)
      return false
    })
    // Hold the old presentation while a replacement earns its delay.
    // Otherwise the footer collapses, then immediately pushes the chat back up.
    if (rows.length < this.rows.length && Number.isFinite(wake) && source.length >= this.rows.length) {
      this.holdUntil ||= now + 120
      if (now < this.holdUntil) return Math.ceil(Math.min(wake, this.holdUntil) - now)
    }
    this.holdUntil = 0
    if (
      rows.length !== this.rows.length ||
      rows.some((row, i) => {
        const old = this.rows[i]
        return (
          row.key !== old.key ||
          row.name !== old.name ||
          row.category !== old.category ||
          row.detail !== old.detail ||
          row.target !== old.target ||
          row.checklistId !== old.checklistId ||
          row.toolUseId !== old.toolUseId
        )
      })
    )
      this.rows = rows
    return Number.isFinite(wake) ? Math.ceil(wake - now) : 0
  }
}
