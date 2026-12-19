import type { WorkflowView } from './workflows'
import { internalPrompt } from './claude'

// Agent tool calls, CLI tasks and saved transcripts use three different IDs.
// Link those IDs explicitly. Descriptions are never unique (especially in a team).
export type AgentFile = {
  id: string
  workflowRunId?: string
  workflowPhase?: string
  toolUseId?: string
  parentAgentId?: string
  modified: number
  bytes: number
  name?: string
  agentType?: string
  description?: string
  model?: string
  finished?: boolean
  stopped?: boolean
}
export type AgentView = {
  key: string
  id?: string
  taskId?: string
  parent?: string
  type?: string
  name?: string
  title?: string
  prompt?: string
  model?: string
  progress?: string
  background?: boolean
  status: 'running' | 'paused' | 'completed' | 'stopped' | 'history'
  started?: number
  usage?: { total_tokens?: number; duration_ms?: number; tool_uses?: number }
  lastTool?: string
  action?: string
  lastToolId?: string
  toolCount: number
  output?: unknown
  error?: boolean
  file?: AgentFile
  events: any[]
}

type Tasks = Record<string, any>
const terminal = (status: string) => ['completed', 'failed', 'killed', 'stopped'].includes(status)
const done = (task: any) => task.subtype === 'task_notification' || terminal(task.status)
export const isWorkflow = (task: any) =>
  task?.task_type === 'local_workflow' || Array.isArray(task?.workflow_progress)
export const isAgent = (task: any) =>
  task &&
  !isWorkflow(task) &&
  !task.workflow_run_id &&
  !task.workflowRunId &&
  (task.subagent_type ||
    ['agent', 'local_agent', 'remote_agent', 'in_process_teammate'].includes(task.task_type))

export function runningWorkflows(tasks: Tasks) {
  return Object.values(tasks).filter(
    (task) => isWorkflow(task) && !done(task) && task.status !== 'paused',
  ).length
}

export function runningAgents(tasks: Tasks) {
  return Object.values(tasks).filter((task) => isAgent(task) && !done(task) && task.status !== 'paused')
    .length
}

export function updateTasks(tasks: Tasks, message: any): Tasks {
  if (message.subtype === 'background_tasks_changed' && Array.isArray(message.tasks)) {
    const next = { ...tasks }
    const present = new Set<string>()
    for (const entry of message.tasks) {
      const id = entry.task_id
      if (!id) continue
      present.add(id)
      const old = tasks[id]
      const prior = old?.run_id && entry.run_id && old.run_id !== entry.run_id ? undefined : old
      next[id] = {
        ...prior,
        ...entry,
        subtype: prior?.subtype || 'task_started',
        is_backgrounded: true,
        inSnapshot: true,
      }
    }
    for (const [id, old] of Object.entries(tasks)) {
      if (old.inSnapshot && !present.has(id) && !done(old) && old.status !== 'paused') {
        next[id] = { ...old, subtype: 'task_notification', status: 'stopped', inSnapshot: false }
      }
    }
    return next
  }
  const id = message.task_id
  if (
    !id ||
    !['task_started', 'task_progress', 'task_updated', 'task_notification'].includes(message.subtype)
  )
    return tasks
  const old = tasks[id]
  const start = message.subtype === 'task_started'
  if (!start && old?.run_id && message.run_id && old.run_id !== message.run_id) return tasks
  if (!start && old && done(old) && message.subtype !== 'task_notification') return tasks
  const task = start
    ? {
        ...message,
        prompt: message.prompt ?? old?.prompt,
        started: Date.now(),
        inSnapshot: old?.inSnapshot,
      }
    : { ...old, ...message, ...message.patch }
  if (terminal(task.status)) task.subtype = 'task_notification'
  return { ...tasks, [id]: task }
}

function resultId(content: any) {
  const blocks = Array.isArray(content) ? content : [{ text: content }]
  for (const block of blocks) {
    const id = block?.text?.match?.(/^agentId:\s*([A-Za-z0-9_-]{1,128})\b/m)?.[1]
    if (id) return id as string
  }
}

// Claude returns a routing receipt instead of an answer for background work.
export function agentReceipt(value: any) {
  const first = Array.isArray(value) ? value[0]?.text : value
  return typeof first === 'string' && /^Async agent launched successfully\b/.test(first)
}

export function agentAnswer(text: string) {
  return text
    .replace(/\s*<usage>[\s\S]*?<\/usage>\s*$/, '')
    .replace(/\s*^agentId:\s*[\w-]+[^\n]*\s*$/m, '')
    .trim()
}

// A worker is a detail view scoped to one run, never a member of the
// main conversation's agent catalog. An ID alone cannot identify a log.
export function workflowAgent(run: WorkflowView, id: string, files: AgentFile[]): AgentView | undefined {
  if (!id) return
  for (const phase of run.phases) {
    const worker = phase.workers.find((w) => w.id === id)
    if (!worker) continue
    const file = run.runId ? files.find((f) => f.workflowRunId === run.runId && f.id === id) : undefined
    return {
      key: run.key + '/' + id,
      id,
      file,
      title: worker.name || file?.description,
      type: phase.title,
      model: file?.model,
      lastTool: worker.tool,
      toolCount: 0,
      events: [],
      usage: { total_tokens: worker.tokens, duration_ms: worker.duration },
      status:
        worker.state === 'cached'
          ? 'completed'
          : worker.state === 'skipped'
            ? 'stopped'
            : worker.state === 'queued'
              ? 'running'
              : worker.state,
    }
  }
}

export function agentRows(
  events: readonly any[],
  tasks: Tasks,
  files: AgentFile[],
  busy: boolean,
): AgentView[] {
  const entries = new Map<string, AgentView>()
  function entry(key: string): AgentView {
    let row = entries.get(key)
    if (!row) {
      row = { key, status: 'history', toolCount: 0, events: [] }
      entries.set(key, row)
    }
    return row
  }
  let turn = 0
  const invocations = new Map<string, number>()
  const childCalls = new Set<string>()
  const workflowCalls = new Set<string>()
  for (const event of events) {
    const parent = event.parent_tool_use_id
    if (workflowCalls.has(parent) || event.workflow_run_id || event.workflowRunId) continue
    if (parent && ['assistant', 'user', 'stream_event', 'tool_progress'].includes(event.type)) {
      const row = entry(parent)
      row.events.push(event)
      if (event.type === 'assistant' && event.message?.model) row.model = event.message.model
    }
    if (event.type === 'result' && !parent) turn++
    const data = event.message?.content
    if (
      !parent &&
      event.type === 'user' &&
      !internalPrompt(event) &&
      (typeof data === 'string' || (Array.isArray(data) && data.some((b: any) => b?.type === 'text')))
    )
      turn++
    let blocks: any[]
    if (event.type === 'stream_event' && event.event?.type === 'content_block_start')
      blocks = [event.event.content_block]
    else if ((event.type === 'assistant' || event.type === 'user') && Array.isArray(data)) blocks = data
    else continue
    for (const block of blocks) {
      if (block?.type === 'tool_use' && block.id) {
        if (block.name === 'Workflow') workflowCalls.add(block.id)
        if (parent) {
          const caller = entry(parent)
          if (!childCalls.has(block.id)) {
            caller.toolCount++
            caller.lastTool = block.name
            caller.lastToolId = block.id
            caller.action = undefined
            childCalls.add(block.id)
          }
          const desc = block.input?.description
          if (
            caller.lastToolId === block.id &&
            typeof desc === 'string' &&
            desc.trim() &&
            desc !== block.input.command
          )
            caller.action = desc.trim().split(/\r?\n/)[0]
        }
        if (block.name !== 'Agent' && block.name !== 'Task') continue
        const input = block.input || {}
        const row = entry(block.id)
        invocations.set(row.key, turn)
        row.parent = parent
        row.title = input.description
        row.name = input.name
        row.type = input.subagent_type
        row.prompt = input.prompt
        row.model ||= input.model
        row.background = input.run_in_background
      } else if (block?.type === 'tool_result') {
        const row = entries.get(block.tool_use_id)
        if (!row) continue
        row.id = event.agentId || event.tool_use_result?.agentId || resultId(block.content)
        row.output = block.content
        row.error = !!block.is_error
        row.background ||= event.tool_use_result?.isAsync || agentReceipt(block.content)
        row.status = row.error ? 'stopped' : row.background ? 'history' : 'completed'
      }
    }
  }
  const byId = new Map<string, AgentView>()
  for (const row of entries.values()) {
    if (row.id) byId.set(row.id, row)
    if (busy && row.output == null && invocations.get(row.key) === turn) row.status = 'running'
  }
  for (const task of Object.values(tasks)) {
    if (
      task.workflow_run_id ||
      task.workflowRunId ||
      isWorkflow(task) ||
      workflowCalls.has(task.parent_tool_use_id) ||
      !task.task_id ||
      (!isAgent(task) && !entries.has(task.tool_use_id))
    )
      continue
    const row =
      entries.get(task.tool_use_id) || byId.get(task.task_id) || entry(task.tool_use_id || task.task_id)
    row.taskId = task.task_id
    row.parent ||= task.parent_task_id
    row.type ||= task.subagent_type
    row.title ||= task.description
    row.prompt ||= task.prompt
    row.progress = task.summary || task.error || (task.description !== row.title ? task.description : '')
    row.started = task.started
    row.background = task.is_backgrounded ?? row.background
    if (task.last_tool_name && task.last_tool_name !== row.lastTool) row.action = undefined
    row.lastTool = task.last_tool_name || row.lastTool
    row.usage = task.usage || { duration_ms: task.duration_ms }
    row.status = done(task)
      ? task.status === 'completed'
        ? 'completed'
        : 'stopped'
      : task.status === 'paused'
        ? 'paused'
        : 'running'
    byId.set(task.task_id, row)
  }
  for (const file of files) {
    if (file.workflowRunId) continue
    const row =
      entries.get(file.toolUseId || '') || byId.get(file.id) || entry(file.toolUseId || file.id)
    row.id = file.id
    row.file = file
    row.type ||= file.agentType
    row.title ||= file.description
    row.name ||= file.name
    row.model ||= file.model
    row.parent ||= file.parentAgentId
    if (!row.taskId && (file.stopped || file.finished))
      row.status = file.stopped ? 'stopped' : 'completed'
  }
  const rank = (row: AgentView) => (row.status === 'running' ? 0 : row.status === 'paused' ? 1 : 2)
  return [...entries.values()].sort(
    (a, b) =>
      rank(a) - rank(b) || (b.file?.modified || b.started || 0) - (a.file?.modified || a.started || 0),
  )
}
