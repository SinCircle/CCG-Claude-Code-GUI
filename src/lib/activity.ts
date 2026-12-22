import { agentLabel, agentTask, isAgent, isWorkflow, taskRunning, type AgentView } from './agents'
import { currentTitle, toolGlyph, toolName } from './fold/detail'
import type { ChecklistItem } from './checklist'
import type { Lang } from './claude'
import type { Job, JobIndex } from './jobs'
import type { WorkflowView } from './workflows'

export const categories = ['agents', 'workflows', 'tasks', 'question', 'monitor', 'commands'] as const
export type Category = (typeof categories)[number]
export type Activity = {
  key: string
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
function description(value: unknown, command?: string, workflow = false) {
  const text = firstLine(value)
  // In a title '/' is also punctuation. Exclude absolute paths, lone
  // relative paths and file references, without discarding prose like A/B.
  const path = workflow ? /(?:^|[\s:])(?:[.~]*)\/\S|^[\w.-]+(?:\/[\w.-]+)+$|\/[\w.-]+\.\w+\b/ : /\//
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
  const step = action && description(currentTitle(action, lang))
  const progress = agentLabel(agent.progress)
  const detail =
    step ||
    (progress !== name && description(progress)) ||
    (lastTool && toolName(lastTool, lang)) ||
    agent.title ||
    ''
  return { name, detail: detail === name ? '' : detail, glyph }
}

function workflowActivity(task: any, run?: WorkflowView) {
  const label = (value: unknown) => description(agentLabel(value), task.command, true)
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
  index?: JobIndex,
  lang: Lang = 'en',
  workflows: readonly WorkflowView[] = [],
): Activity[] {
  const rows: Activity[] = []
  for (const [id, task] of Object.entries(tasks)) {
    if (!taskRunning(task)) continue
    const category = isWorkflow(task) ? 'workflows' : isAgent(task) ? 'agents' : null
    if (!category) continue
    const { name, detail } =
      category === 'agents'
        ? agentActivity(agentTask(task, index?.agent(task)), lang)
        : workflowActivity(
            task,
            workflows.find((run) => run.taskId === id),
          )
    rows.push({
      key: category + ':' + id,
      category,
      name,
      detail,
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
