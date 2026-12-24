import { agentEventParent, agentLabel, agentResultId, agentTool, isAgent, isWorkflow } from './agents'
import type { Action } from './fold/feed'
import {
  resultState,
  savedTaskState,
  taskNotice,
  taskState,
  toolReceipt,
  type TaskState,
} from './taskState'

type Call = { name: string; title?: string; command?: string; agentName?: string }
type Saved = { call?: string; output?: string; state?: Job['state']; background?: boolean }
export type Job = {
  id: string
  toolUseId?: string
  run?: string
  started?: number
  monitor: boolean
  title?: string
  summary?: string
  command?: string
  output?: string
  state: TaskState
  live: boolean
  shell: boolean
  background: boolean
}
export type CommandTarget = Pick<Job, 'id' | 'toolUseId' | 'background' | 'started'>

// Monitor and Bash can both arrive as local_bash. Classify the resolved job
// once the originating tool is known, and never count a historical receipt.
export function activeJobSection(job: Job) {
  if (!job.live || job.state !== 'running') return
  return job.monitor ? 'monitor' : job.shell ? 'commands' : 'tasks'
}

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

// Monitor and Bash both report local_bash. Only the originating tool call
// distinguishes them. Never associate tasks by title or open a reported file.
export class JobIndex {
  private calls = new Map<string, Call>()
  // Background snapshots carry the task ID but can omit the launching tool.
  private agentCalls = new Map<string, string>()
  private steps = new Map<string, Action>()

  // Correlate child actions by invocation, never by a non-unique task title.
  agent(task: any) {
    const id = task.tool_use_id || this.agentCalls.get(task.task_id)
    const call = this.calls.get(id)
    return { name: call?.agentName, title: call?.title, action: this.steps.get(id) }
  }

  private saved = new Map<string, Saved>()
  private count = 0
  private first: unknown
  private last: unknown

  private record(e: any) {
    if (e.type === 'system' && e.task_id) {
      const saved = this.saved.get(e.task_id) ?? {}
      const call = e.tool_use_id || saved.call
      if (this.calls.get(call)?.name === 'Monitor') {
        saved.call = call
        saved.state = savedTaskState(e) ?? saved.state
        this.saved.set(e.task_id, saved)
      }
      return
    }
    const parent = agentEventParent(e)
    if (parent && (e.agent_id || e.task_description)) {
      if (e.agent_id) this.agentCalls.set(e.agent_id, parent)
      // After compaction the first available frame may be from the child.
      const call = this.calls.get(parent)
      const title = agentLabel(e.task_description)
      if (title && !call?.title) this.calls.set(parent, { name: 'Agent', ...call, title })
    }
    if (e.type !== 'user' && e.type !== 'assistant') return
    const content = e.message?.content
    const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }]
    for (const b of blocks) {
      if (b?.type === 'tool_use' && b.id) {
        const input = b.input
        if (parent) this.steps.set(parent, agentTool(b))
        this.calls.set(b.id, {
          name: b.name,
          agentName: b.name === 'Agent' || b.name === 'Task' ? text(input?.name) : undefined,
          title: text(b.input?.description),
          command: text(b.input?.command),
        })
      } else if (b?.type === 'tool_result') {
        const tool = this.calls.get(b.tool_use_id)?.name
        if (tool === 'Agent' || tool === 'Task') {
          const agent = agentResultId(e, b)
          if (agent) this.agentCalls.set(agent, b.tool_use_id)
        }
        const result = toolReceipt(e, b)
        const id = text(result?.taskId || result?.backgroundTaskId)
        if (id && (tool === 'Monitor' || tool === 'Bash' || tool === 'PowerShell')) {
          const saved = this.saved.get(id) ?? {}
          saved.call = b.tool_use_id
          if (result.backgroundTaskId) saved.background = true
          saved.state ??= resultState(b, result)
          this.saved.set(id, saved)
        }
      } else if (e.type === 'user' && b?.type === 'text') {
        const notice = taskNotice(b.text)
        if (!notice?.id) continue
        const saved = this.saved.get(notice.id) ?? {}
        const event = b.text.match(/<event>([\s\S]*?)<\/event>/)?.[1]?.trim()
        if (notice.call) saved.call = notice.call
        if (event) saved.output = [saved.output, event].filter(Boolean).join('\n').slice(-8192)
        if (notice.state) saved.state = notice.state
        this.saved.set(notice.id, saved)
      }
    }
  }

  update(events: readonly any[], tasks: Record<string, any>): Job[] {
    if (this.count && (events[0] !== this.first || events[this.count - 1] !== this.last)) {
      this.calls.clear()
      this.agentCalls.clear()
      this.steps.clear()
      this.saved.clear()
      this.count = 0
    }
    for (; this.count < events.length; this.count++) this.record(events[this.count])
    this.first = events[0]
    this.last = events.at(-1)
    const rows: Job[] = []
    const ids = new Set([...this.saved.keys(), ...Object.keys(tasks)])
    for (const id of ids) {
      const task = Object.hasOwn(tasks, id) ? tasks[id] : undefined
      const saved = this.saved.get(id)
      const toolUseId = task?.tool_use_id || saved?.call
      const call = this.calls.get(toolUseId)
      if (
        task?.workflow_run_id ||
        task?.workflowRunId ||
        isWorkflow(task) ||
        call?.name === 'Workflow' ||
        isAgent(task) ||
        call?.name === 'Agent' ||
        call?.name === 'Task'
      )
        continue
      const monitor = call?.name === 'Monitor' || task?.task_type === 'monitor'
      if (!task && !monitor) continue
      const title = call?.title || text(task?.description)
      const summary = text(task?.summary) || text(task?.error)
      const state = task ? taskState(task, saved?.state) : (saved?.state ?? 'history')
      rows.push({
        id,
        toolUseId,
        run: task?.run_id,
        started: task?.started,
        monitor,
        title,
        state,
        live: !!task,
        // The CLI also registers long foreground commands as local_bash.
        // Both have inspectable output, but only detached jobs outlive the turn.
        background: task?.is_backgrounded ?? saved?.background ?? false,
        shell:
          monitor ||
          task?.task_type === 'local_bash' ||
          call?.name === 'Bash' ||
          call?.name === 'PowerShell',
        command: call?.command,
        output: saved?.output,
        summary: summary !== title && !/^Monitor ".*" stream ended/.test(summary) ? summary : undefined,
      })
    }
    const rank = (job: Job) => (job.state === 'running' ? 0 : job.state === 'paused' ? 1 : 2)
    return rows.reverse().sort((a, b) => rank(a) - rank(b))
  }
}
