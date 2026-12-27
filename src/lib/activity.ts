import { agentLabel, agentRows, isWorkflow, taskRunning, type AgentView } from './agents'
import { currentTitle, toolGlyph, toolInput, toolName } from './fold/detail'
import type { ChecklistItem } from './checklist'
import type { Lang } from './claude'
import { activeJobSection, type Job } from './jobs'
import type { WorkflowView } from './workflows'

export const categories = ['agents', 'workflows', 'tasks', 'question', 'monitor', 'commands'] as const
export type Category = (typeof categories)[number]
export type Activity = {
  key: string
  parent?: string
  name?: string
  category: Category
  detail: string
  target?: string
  checklistId?: string
}

// Some CLI snapshots put the shell source itself in "description". Keep raw
// commands, paths, output and side questions out of the transcript footer.
function firstLine(value: unknown) {
  return typeof value === 'string' ? value.trim().split(/\r?\n/, 1)[0].replace(/\s+/g, ' ') : ''
}
// Agent and workflow captions can contain terms like A/B. Reject absolute
// paths, lone relative paths and file references, not all slash punctuation.
const captionPath = /(?:^|[\s:])[.~]*\/\S|^[\w.-]+(?:\/[\w.-]+)+$|\/[\w.-]+\.\w+\b/

function description(value: unknown, command?: string, path = /\//) {
  const text = firstLine(value)
  if (
    !text ||
    path.test(text) ||
    text === firstLine(command) ||
    /[\\|<>{}$;&\x60]|(?:^|\s)--?[a-z]/i.test(text) ||
    /^(?:bash|cd|cmd|echo|git|node|npm|npx|pnpm|powershell|pwsh|python3?|sh|yarn)(?:\.exe)?\s/i.test(
      text,
    )
  )
    return ''
  const chars = Array.from(text)
  return chars.length > 72 ? chars.slice(0, 71).join('') + '…' : text
}

// A launch title is a name, not shell output. Keep punctuation such as A/B
// intact and let each view ellipsize it according to its available width.
export function agentName(agent: Pick<AgentView, 'name' | 'title'>) {
  return agent.name || agent.title
}

export function agentActivity(
  agent: Pick<AgentView, 'name' | 'title' | 'lastTool' | 'action' | 'progress'>,
  lang: Lang,
) {
  const name = agentName(agent)
  const { action, lastTool } = agent
  const glyph = action ? toolGlyph(action) : lastTool
  const command = action && toolInput(action).command
  const step = action && description(currentTitle(action, lang), command, captionPath)
  const progress = agentLabel(agent.progress)
  const detail =
    step ||
    (progress !== name && description(progress, command, captionPath)) ||
    (lastTool && toolName(lastTool, lang)) ||
    agent.title ||
    ''
  return { name, detail: detail === name ? '' : detail, glyph }
}

function workflowActivity(task: any, run?: WorkflowView) {
  const label = (value: unknown) => description(agentLabel(value), task.command, captionPath)
  const live = label(task.description)
  const title = label(run?.title) || live || label(run?.name) || label(task.workflow_name)
  const progress = label(task.summary) || live
  return {
    name: title && progress && title !== progress ? title : undefined,
    detail: progress || title,
  }
}

export function sessionActivity(
  tasks: Record<string, any>,
  jobs: readonly Job[],
  checklist: readonly ChecklistItem[],
  sidePending: string,
  agents: readonly AgentView[] = agentRows([], tasks, [], false),
  lang: Lang = 'en',
  workflows: readonly WorkflowView[] = [],
  showBackgroundCommands = false,
): Activity[] {
  const rows: Activity[] = []
  for (const [id, task] of Object.entries(tasks)) {
    if (!taskRunning(task) || !isWorkflow(task)) continue
    const { name, detail } = workflowActivity(
      task,
      workflows.find((run) => run.taskId === id),
    )
    rows.push({ key: 'workflows:' + id, category: 'workflows', name, detail, target: id })
  }
  for (const agent of agents) {
    if (agent.status !== 'running') continue
    const { name, detail } = agentActivity(agent, lang)
    rows.push({
      key: 'agents:' + agent.key,
      parent: agent.parent && 'agents:' + agent.parent,
      category: 'agents',
      name,
      detail,
      target: agent.taskId || agent.key,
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
  for (const job of jobs) {
    const category = activeJobSection(job)
    if (!category) continue
    // While Claude works, its tool group already shows the command.
    // A child agent's commands stay in its own timeline.
    if (category === 'commands' && (!showBackgroundCommands || !job.background || job.parent)) continue
    rows.push({
      key: 'job:' + job.id,
      category,
      detail: description(job.title, job.command || tasks[job.id]?.command),
      target: job.id,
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
    // A refreshed task snapshot may reorder running jobs. Only new jobs take
    // their incoming slots. Keep the other rows in their existing order while
    // neighbouring slots expand or collapse, using their latest descriptions.
    const added = new Map(rows.map((row) => [row.key, row]))
    const retained: Activity[] = []
    for (const old of this.rows) {
      const next = added.get(old.key)
      if (!next || old.category !== next.category) continue
      retained.push(next)
      added.delete(old.key)
    }
    let index = 0
    for (let i = 0; i < rows.length; i++) if (!added.has(rows[i].key)) rows[i] = retained[index++]
    if (
      rows.length !== this.rows.length ||
      rows.some((row, i) => {
        const old = this.rows[i]
        return (
          row.key !== old.key ||
          row.parent !== old.parent ||
          row.name !== old.name ||
          row.category !== old.category ||
          row.detail !== old.detail ||
          row.target !== old.target ||
          row.checklistId !== old.checklistId
        )
      })
    )
      this.rows = rows
    return Number.isFinite(wake) ? Math.ceil(wake - now) : 0
  }
}
