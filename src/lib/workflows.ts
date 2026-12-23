import { isWorkflow, taskUsage } from './agents'
import {
  reportedState,
  resultState,
  savedTaskState,
  taskNotice,
  taskState,
  toolReceipt,
  type RunState,
  type TaskState,
} from './taskState'
import { workflowMeta } from './workflowMeta'

export type Worker = {
  index: number
  id: string
  name: string
  state: RunState
  tool: string
  lookupSummary?: string
  toolCalls?: number
  tokens?: number
  started?: number
  duration?: number
}
export type Phase = { index: number; title: string; workers: Worker[]; started?: boolean }
type RecordData = {
  key: string
  meta?: ReturnType<typeof workflowMeta>
  receipt?: any
  state?: TaskState
  progress?: any[]
  usage?: ReturnType<typeof taskUsage>
}
export type WorkflowView = {
  key: string
  runId: string
  taskId?: string
  name: string
  title: string
  state: TaskState
  phases: Phase[]
  agents: number
  tokens?: number
  duration?: number
  tools?: number
}
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

function workerState(status: unknown, parent: TaskState): RunState {
  if (status === 'cached' || status === 'skipped') return status
  const state = reportedState(status)
  if (state) return state
  // Only unfinished workers follow a pause or stop of the parent. A final
  // workflow result cannot establish success or failure for each worker.
  if (parent === 'stopped') return 'stopped'
  if (parent !== 'running' && parent !== 'paused') return 'history'
  return status === 'queued' ? 'queued' : parent
}

// Only trim a matching phase prefix. Labels can contain other colons, including paths.
export function workerLabel(title: string, label: string) {
  const match = label.match(/^([^:：]+)[:：]\s*(.+)$/)
  return match && match[1].trim() === title && match[2].trim() ? match[2].trim() : label
}

// Workers and even command prefixes can repeat. Only reuse a description
// for the same live call. Heartbeats and token counts do not change it.
export function workerActionKey(session: string, run: WorkflowView, worker: Worker) {
  if (
    !session ||
    !run.runId ||
    run.state !== 'running' ||
    worker.state !== 'running' ||
    !worker.id ||
    !worker.tool ||
    !worker.lookupSummary
  )
    return ''
  return JSON.stringify([
    session,
    run.runId,
    run.key,
    worker.id,
    worker.index,
    worker.tool,
    worker.toolCalls,
    worker.lookupSummary,
  ])
}

export function phaseInfo(run: WorkflowView, phase: Phase) {
  const workers = phase.workers
  const total = workers.length
  const done = workers.filter((w) => w.state === 'completed' || w.state === 'cached').length
  const running = workers.some((w) => w.state === 'running')
  const queued = workers.some((w) => w.state === 'queued')
  const working = run.state === 'running' && (running || queued)
  const stoppedCount = workers.filter((w) => w.state === 'stopped').length
  const failedCount = workers.filter((w) => w.state === 'failed').length
  const pausedCount = workers.filter((w) => w.state === 'paused').length
  // A snapshot may arrive between two workers in one phase. Wait for
  // the next phase or the final receipt before automatically folding it.
  const latest =
    (phase.started || total > 0) &&
    !run.phases.some((p) => p.index > phase.index && (p.started || p.workers.length))
  const current = run.state === 'running' && (working || latest)
  function phaseState(): RunState {
    if (running) return 'running'
    if (pausedCount || (queued && run.state === 'paused')) return 'paused'
    if (queued) return 'queued'
    if (failedCount) return 'failed'
    if (stoppedCount) return 'stopped'
    if (total && done === total) return 'completed'
    if (total && workers.every((w) => w.state === 'skipped')) return 'skipped'
    if (!total && !phase.started) return 'queued'
    if (!total && latest && run.state !== 'completed') return run.state
    return 'history'
  }
  return {
    state: phaseState(),
    total,
    done,
    working,
    current,
    stoppedCount,
    failedCount,
    pausedCount,
    defaultOpen: !!total && (current || failedCount > 0 || stoppedCount > 0 || pausedCount > 0),
  }
}

function project(row: RecordData, live?: any): WorkflowView {
  const r = row.receipt
  const status = live ? taskState(live, row.state) : (row.state ?? 'history')
  const phases = new Map<number, Phase>()
  function phase(index: number, title: string) {
    let entry = phases.get(index)
    if (!entry) {
      entry = { index, title, workers: [] }
      phases.set(index, entry)
    } else if (title) entry.title = title
    return entry
  }
  const planned = Array.isArray(r?.phases) && r.phases.length ? r.phases : row.meta?.phases
  planned?.forEach((p: any, i: number) => phase(i + 1, text(p?.title) || text(p)))
  const progress = live?.workflow_progress ?? row.progress ?? r?.workflowProgress
  // A snapshot replaces the previous one. A queued worker may have no agentId yet.
  const workers = new Map<number, any>()
  if (Array.isArray(progress))
    for (const p of progress) {
      if (number(p?.index) == null) continue
      if (p.type === 'workflow_phase') phase(p.index, text(p.title)).started = true
      if (p.type === 'workflow_agent') workers.set(p.index, p)
    }
  for (const [index, p] of workers) {
    phase(number(p.phaseIndex) ?? 0, text(p.phaseTitle)).workers.push({
      index,
      id: text(p.agentId),
      name: text(p.label),
      state: workerState(
        p.skipped === true ? 'skipped' : p.cached === true ? 'cached' : p.state,
        status,
      ),
      // A command prefix or URL, exclusively for verifying a transcript match.
      tool: text(p.lastToolName),
      lookupSummary: text(p.lastToolSummary),
      toolCalls: number(p.toolCalls),
      tokens: number(p.tokens),
      started: number(p.startedAt) || undefined,
      duration: number(p.durationMs),
    })
  }
  const usage = taskUsage(live, row.usage)
  return {
    key: row.key,
    runId: text(r?.runId),
    taskId: live?.task_id,
    name: text(r?.workflowName) || text(live?.workflow_name) || row.meta?.name || '',
    title: text(r?.summary) || row.meta?.description || text(live?.description),
    state: status,
    phases: [...phases.values()].sort((a, b) => a.index - b.index),
    agents: number(r?.agentCount) ?? workers.size,
    tokens: number(usage?.total_tokens) ?? number(r?.totalTokens),
    duration: number(usage?.duration_ms) ?? number(r?.durationMs),
    tools: number(usage?.tool_uses) ?? number(r?.totalToolCalls),
  }
}

// A workflow's tool ID, background task ID and on-disk run ID are distinct.
// A launch receipt alone never means a restored session owns a live process.
export class WorkflowIndex {
  private calls = new Map<string, RecordData>()
  private byTask = new Map<string, RecordData>()
  private count = 0
  private first: unknown
  private last: unknown
  private previous?: Record<string, any>
  private views: WorkflowView[] = []
  private changed = false

  private record(e: any) {
    if (e?.type === 'system') {
      const row = this.calls.get(e.tool_use_id) || this.byTask.get(e.task_id)
      if (!row) return
      this.changed = true
      if (e.task_id) {
        this.byTask.set(e.task_id, row)
      }
      if (Array.isArray(e.workflow_progress)) row.progress = e.workflow_progress
      row.usage = taskUsage(e, row.usage)
      row.state = savedTaskState(e) ?? row.state
      return
    }
    if (e?.type !== 'assistant' && e?.type !== 'user') return
    const content = e.message?.content
    const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }]
    for (const b of blocks) {
      if (b?.type === 'tool_use' && b.name === 'Workflow' && b.id && !this.calls.has(b.id)) {
        this.changed = true
        const meta = workflowMeta(b.input)
        meta.description ||= text(b.input?.description) || text(b.input?.title)
        this.calls.set(b.id, { key: b.id, meta })
      } else if (b?.type === 'tool_result') {
        const r = toolReceipt(e, b)
        const key = text(b.tool_use_id)
        if (!key || (!this.calls.has(key) && r?.taskType !== 'local_workflow')) continue
        this.changed = true
        const row: RecordData = this.calls.get(key) ?? { key }
        this.calls.set(key, row)
        if (!row.state || row.state === 'history') row.state = resultState(b, r)
        if (r) {
          row.receipt = r
          if (r.taskId) {
            this.byTask.set(r.taskId, row)
          }
        }
      } else if (e.type === 'user') {
        const notice = taskNotice(b?.text)
        if (!notice?.state) continue
        const row = this.byTask.get(notice.id ?? '') ?? this.calls.get(notice.call ?? '')
        if (row) {
          this.changed = true
          row.state = notice.state
        }
      }
    }
  }

  update(events: readonly any[], tasks: Record<string, any>): WorkflowView[] {
    if (this.count && (events[0] !== this.first || events[this.count - 1] !== this.last)) {
      this.changed = true
      this.count = 0
      this.calls.clear()
      this.byTask.clear()
    }
    for (; this.count < events.length; this.count++) this.record(events[this.count])
    this.first = events[0]
    this.last = events.at(-1)
    if (!this.changed && tasks === this.previous) return this.views
    this.changed = false
    this.previous = tasks
    const rows = new Map(this.calls)
    const live = new Map<string, any>()
    for (const task of Object.values(tasks)) {
      if (!isWorkflow(task)) continue
      const key = this.byTask.get(task.task_id)?.key || task.tool_use_id || task.task_id
      if (!rows.has(key)) rows.set(key, { key })
      live.set(key, task)
    }
    const views = Array.from(rows.values(), (row) => project(row, live.get(row.key)))
    this.views = views.reverse()
    return this.views
  }
}
