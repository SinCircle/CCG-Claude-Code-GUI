import type { WorkflowView } from './workflows'
import type { Action } from './fold/feed'
import { internalPrompt } from './claude'
import { eventTime } from './fold/time'
import {
  reportedState,
  resultState,
  savedTaskState,
  taskNotice,
  taskState,
  toolReceipt,
  type RunState,
} from './taskState'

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
  status?: string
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
  status: RunState
  started?: number
  usage?: { total_tokens?: number; duration_ms?: number; tool_uses?: number }
  lastTool?: string
  action?: Action
  toolCount: number
  output?: unknown
  error?: boolean
  file?: AgentFile
  events: any[]
}

type Tasks = Record<string, any>
const done = (task: any) => {
  const state = taskState(task)
  return state === 'completed' || state === 'failed' || state === 'stopped'
}
export const taskRunning = (task: any) => taskState(task) === 'running'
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
  return Object.values(tasks).filter((task) => isWorkflow(task) && taskRunning(task)).length
}

export function runningAgents(tasks: Tasks) {
  return Object.values(tasks).filter((task) => isAgent(task) && taskRunning(task)).length
}

// A subagent type is a role, never a display name. Some adapters also
// copy the default type into explicit name/description fields.
export function agentLabel(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string') continue
    const label = value.trim().split(/\r?\n/, 1)[0].trim()
    if (label && !/^general[-_ ]purpose$/i.test(label)) return label
  }
}

// The footer indexes events incrementally, while the side panel can also
// replay archives. Resolve the same launch identity and current tool in both.
export function agentTask(task: any, launch: Pick<AgentView, 'name' | 'title' | 'action'> = {}) {
  const title = agentLabel(launch.title, task.ccgAgentTitle, task.task_description, task.description)
  const lastTool = task.last_tool_name || launch.action?.name
  return {
    name: agentLabel(launch.name, task.agent_name, task.name),
    title,
    lastTool,
    action: launch.action?.name === lastTool ? launch.action : undefined,
    progress: task.summary || task.error || (task.description !== title ? task.description : ''),
  }
}

export function agentTool(block: any): Action {
  return { role: 'tool', depth: 0, name: block.name, toolUseId: block.id, input: block.input }
}

export function agentEventParent(event: any): string | undefined {
  if (
    event.parent_tool_use_id &&
    !event.workflow_run_id &&
    !event.workflowRunId &&
    ['assistant', 'user', 'stream_event', 'tool_progress'].includes(event.type)
  )
    return event.parent_tool_use_id
}

const metric = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined)
const stamp = (value: unknown) => metric(value) ?? eventTime(value)

// Notifications and patches can report just one counter. Replay the same
// partial updates as the live index, without starting a clock for old rows.
export function taskUsage(event: any, prior?: AgentView['usage']) {
  const patch = event?.patch
  const duration =
    metric(patch?.usage?.duration_ms) ??
    metric(patch?.duration_ms) ??
    metric(event?.usage?.duration_ms) ??
    metric(event?.duration_ms)
  const tokens = metric(patch?.usage?.total_tokens) ?? metric(event?.usage?.total_tokens)
  const tools = metric(patch?.usage?.tool_uses) ?? metric(event?.usage?.tool_uses)
  if (duration == null && tokens == null && tools == null) return prior
  const usage = { ...prior }
  if (duration != null) usage.duration_ms = duration
  if (tokens != null) usage.total_tokens = tokens
  if (tools != null) usage.tool_uses = tools
  return usage
}

// Reports are cumulative and can be partial. Only a new run starts fresh.
// While running, started is the clock origin adjusted for any paused time.
function mergeTask(prior: any, event: any, now: number) {
  // A patch contributes to this snapshot only. Do not let it override future reports.
  const { patch, ...fields } = event
  const task = { ...prior, ...fields, ...patch }
  if (isAgent(task)) {
    // Progress reports may replace description with the current step.
    task.ccgAgentTitle = agentLabel(prior?.ccgAgentTitle, task.task_description, task.description)
    task.agent_name = agentLabel(task.agent_name, prior?.agent_name, task.name)
  }
  const state = taskState(task)
  if (state === 'paused' && task.subtype === 'task_notification') task.subtype = 'task_updated'
  if (done(task)) {
    task.status = state
    task.subtype = 'task_notification'
  }
  const update = taskUsage(event)
  const usage = { ...prior?.usage, ...update }
  const reported = update?.duration_ms
  const previous = metric(prior?.usage?.duration_ms) ?? metric(prior?.duration_ms)
  const start =
    stamp(event.started) ??
    stamp(event.start_time_ms) ??
    stamp(event.start_time) ??
    stamp(event.started_at) ??
    stamp(event.startTime) ??
    (event.subtype === 'task_started' && !event.inSnapshot ? eventTime(event.timestamp) : undefined)
  let elapsed = reported ?? previous
  if (taskRunning(task)) {
    // A first snapshot may describe a process already several minutes old.
    const origin = prior?.status === 'paused' ? now : (prior?.started ?? start ?? now)
    task.started = Math.min(origin, now - (elapsed ?? 0))
  } else if (reported === undefined && (!prior || taskRunning(prior))) {
    const origin = prior?.started ?? start
    if (origin != null) elapsed = Math.max(0, now - origin, previous ?? 0)
  }
  if (elapsed != null) task.duration_ms = usage.duration_ms = elapsed
  if (Object.keys(usage).length) task.usage = usage
  return task
}

export function updateTasks(tasks: Tasks, message: any): Tasks {
  if (message.subtype === 'background_tasks_changed' && Array.isArray(message.tasks)) {
    const next = { ...tasks }
    const now = Date.now()
    const present = new Set<string>()
    for (const entry of message.tasks) {
      const id = entry.task_id
      if (!id) continue
      present.add(id)
      const old = tasks[id]
      const prior = old?.run_id && entry.run_id && old.run_id !== entry.run_id ? undefined : old
      // A delayed snapshot of the same run must not undo its final outcome.
      if (prior && done(prior) && !done(entry)) continue
      next[id] = mergeTask(
        prior,
        {
          ...entry,
          subtype: 'task_started',
          is_backgrounded: true,
          inSnapshot: true,
        },
        now,
      )
    }
    for (const [id, old] of Object.entries(tasks)) {
      if (old.inSnapshot && !present.has(id) && taskRunning(old)) {
        // Disappearance only ends live tracking. The final result can arrive later.
        next[id] = mergeTask(
          old,
          { subtype: 'task_notification', status: undefined, inSnapshot: false },
          now,
        )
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
  const changedRun = old?.run_id && message.run_id && old.run_id !== message.run_id
  if (!start && changedRun) return tasks
  if (!start && old && done(old) && message.subtype !== 'task_notification') return tasks
  const restart = start && old && (changedRun || done(old))
  const task = mergeTask(restart ? undefined : old, message, Date.now())
  if (restart) task.inSnapshot = old.inSnapshot
  return { ...tasks, [id]: task }
}

export function agentResultId(event: any, block: any) {
  const id = toolReceipt(event, block)?.agentId || event.agentId
  if (typeof id === 'string' && id) return id
  const content = block.content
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

// A saved tool result can retain the CLI's trailing usage block even when
// the structured receipt has been removed from the replay.
function receiptUsage(result: any, block: any): AgentView['usage'] {
  const content = block.content
  const tail = Array.isArray(content) ? content.at(-1)?.text : content
  const footer =
    typeof tail === 'string' ? tail.slice(-512).match(/<usage>([^<]*)<\/usage>\s*$/)?.[1] : undefined
  const usage: NonNullable<AgentView['usage']> = {}
  for (const match of footer?.matchAll(/^\s*(total_tokens|duration_ms|tool_uses):\s*(\d+)\s*$/gm) || [])
    usage[match[1] as keyof typeof usage] = Number(match[2])
  const data = result?.usage ?? block.usage
  const tokens = metric(data?.total_tokens) ?? metric(result?.totalTokens)
  const duration =
    metric(data?.duration_ms) ?? metric(result?.totalDurationMs) ?? metric(result?.durationMs)
  const tools = metric(data?.tool_uses) ?? metric(result?.totalToolUseCount)
  if (tokens != null) usage.total_tokens = tokens
  if (duration != null) usage.duration_ms = duration
  if (tools != null) usage.tool_uses = tools
  if (Object.keys(usage).length) return usage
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
      started: worker.started,
      toolCount: 0,
      events: [],
      usage: { total_tokens: worker.tokens, duration_ms: worker.duration },
      status: worker.state,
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
  const byId = new Map<string, AgentView>()
  for (const event of events) {
    const parent = event.parent_tool_use_id
    if (workflowCalls.has(parent) || event.workflow_run_id || event.workflowRunId) continue
    if (event.type === 'system' && event.task_id) {
      const row = entries.get(event.tool_use_id) ?? byId.get(event.task_id)
      if (row) {
        byId.set(event.task_id, row)
        row.status = savedTaskState(event) ?? row.status
        row.usage = taskUsage(event, row.usage)
      }
      continue
    }
    if (agentEventParent(event)) {
      const row = entry(parent)
      row.id ||= event.agent_id
      row.title ||= agentLabel(event.task_description)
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
    else if (event.type === 'user' && typeof data === 'string') blocks = [{ type: 'text', text: data }]
    else continue
    for (const block of blocks) {
      if (block?.type === 'tool_use' && block.id) {
        if (block.name === 'Workflow') workflowCalls.add(block.id)
        if (parent) {
          const caller = entry(parent)
          if (!childCalls.has(block.id)) {
            caller.toolCount++
            caller.lastTool = block.name
            caller.action = agentTool(block)
            childCalls.add(block.id)
          } else if (caller.action?.toolUseId === block.id && block.input)
            caller.action = agentTool(block)
        }
        if (block.name !== 'Agent' && block.name !== 'Task') continue
        const input = block.input || {}
        const row = entry(block.id)
        invocations.set(row.key, turn)
        row.parent = parent
        row.title = agentLabel(input.description, row.title)
        row.name = agentLabel(input.name, row.name)
        row.type = input.subagent_type
        row.prompt = input.prompt
        row.model ||= input.model
        row.background = input.run_in_background
      } else if (block?.type === 'tool_result') {
        const row = entries.get(block.tool_use_id)
        if (!row) continue
        invocations.delete(row.key)
        const result = toolReceipt(event, block)
        row.id = agentResultId(event, block) || row.id
        if (row.id) byId.set(row.id, row)
        if (result?.taskId) byId.set(result.taskId, row)
        const receipt = receiptUsage(result, block)
        if (receipt) row.usage = { ...row.usage, ...receipt }
        row.output = block.content
        row.background ||=
          result?.isAsync || result?.status === 'async_launched' || agentReceipt(block.content)
        if (row.status === 'history') {
          const answered =
            typeof block.content === 'string'
              ? !!block.content.trim()
              : Array.isArray(block.content) && block.content.length > 0
          row.status =
            resultState(block, result) ?? (row.background || !answered ? 'history' : 'completed')
        }
        row.error = row.status === 'failed'
      } else if (event.type === 'user' && block?.type === 'text') {
        const notice = taskNotice(block.text)
        if (!notice?.state) continue
        const row = entries.get(notice.call ?? '') ?? byId.get(notice.id ?? '')
        if (row) row.status = notice.state
      }
    }
  }
  for (const row of entries.values()) {
    if (row.id) byId.set(row.id, row)
    if (busy && row.status === 'history' && invocations.get(row.key) === turn) row.status = 'running'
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
    Object.assign(row, agentTask(task, row))
    row.prompt ||= task.prompt
    row.started = task.started
    row.background = task.is_backgrounded ?? row.background
    row.usage = taskUsage(task, row.usage)
    row.status = taskState(task, row.status)
    byId.set(task.task_id, row)
  }
  for (const file of files) {
    if (file.workflowRunId) continue
    const row =
      entries.get(file.toolUseId || '') || byId.get(file.id) || entry(file.toolUseId || file.id)
    row.id = file.id
    row.file = file
    row.type ||= file.agentType
    row.title ||= agentLabel(file.description)
    row.name ||= agentLabel(file.name)
    row.model ||= file.model
    row.parent ||= file.parentAgentId
    // "finished" alone must not mask an explicit failure or cancellation.
    if (!row.taskId || row.status === 'history') {
      const state = reportedState(file.status)
      if (state === 'stopped' || (state === 'failed' && row.status !== 'stopped')) row.status = state
      else if (state && (row.status === 'history' || row.status === 'running')) row.status = state
    }
  }
  return [...entries.values()]
}

export function agentSections(rows: readonly AgentView[]) {
  const live: AgentView[] = []
  const history: AgentView[] = []
  for (const row of rows) {
    if (row.status === 'running' || row.status === 'paused') live.push(row)
    else history.push(row)
  }
  // Keep launch order while agents work. Each log write changes the mtime,
  // and moving even a keyed row restarts its SVG animations in WebView2.
  const updated = (row: AgentView) => row.file?.modified || row.started || 0
  history.sort((a, b) => updated(b) - updated(a))
  return { live, history }
}
