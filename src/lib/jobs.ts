import { agentLabel, agentResultId, isAgent, isWorkflow } from './agents'
import { basename, type Lang } from './claude'

type Call = { name: string; title?: string; command?: string; agentName?: string }
type Step = { tool: string; title: string; file: string }
type Saved = { call?: string; output?: string; state?: Job['state'] }
export type Job = {
  id: string
  run?: string
  monitor: boolean
  title?: string
  summary?: string
  command?: string
  output?: string
  state: 'history' | 'running' | 'paused' | 'completed' | 'stopped'
  live: boolean
  shell: boolean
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
  private steps = new Map<string, Step>()

  // Correlate child actions by invocation, never by a non-unique task title.
  agent(task: any, lang: Lang) {
    const id = task.tool_use_id || this.agentCalls.get(task.task_id)
    const call = this.calls.get(id)
    const step = this.steps.get(id)
    const name = agentLabel(call?.agentName, task.agent_name, task.name)
    const tool = task.last_tool_name || step?.tool
    const current = step?.tool === tool ? step : undefined
    let action = current?.title
    if (!action && current?.file) {
      const file = current.file
      const zh = lang === 'zh'
      action =
        tool === 'Read'
          ? (zh ? '正在读取 ' : 'Reading ') + file
          : tool === 'Write'
            ? (zh ? '正在写入 ' : 'Writing ') + file
            : (zh ? '正在编辑 ' : 'Editing ') + file
    }
    return { name, action, tool, title: call?.title }
  }

  private saved = new Map<string, Saved>()
  private count = 0
  private first: unknown
  private last: unknown

  private record(e: any) {
    if (e.type !== 'user' && e.type !== 'assistant') return
    if (e.parent_tool_use_id && !e.workflow_run_id && !e.workflowRunId) {
      const parent = e.parent_tool_use_id
      if (e.agent_id) this.agentCalls.set(e.agent_id, parent)
      // After compaction the first available frame may be from the child.
      const call = this.calls.get(parent)
      const title = agentLabel(e.task_description)
      if (title && e.agent_id && !call?.title) this.calls.set(parent, { name: 'Agent', ...call, title })
    }
    const content = e.message?.content
    const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }]
    for (const b of blocks) {
      if (b?.type === 'tool_use' && b.id) {
        const input = b.input
        if (e.parent_tool_use_id && !e.workflow_run_id && !e.workflowRunId) {
          const label = text(input?.description)
          this.steps.set(e.parent_tool_use_id, {
            tool: b.name,
            title: label && label !== input?.command ? label : '',
            file: ['Read', 'Write', 'Edit', 'MultiEdit'].includes(b.name)
              ? basename(text(input?.file_path))
              : '',
          })
        }
        this.calls.set(b.id, {
          name: b.name,
          agentName: b.name === 'Agent' || b.name === 'Task' ? text(input?.name) : undefined,
          title: text(b.input?.description),
          command: text(b.input?.command),
        })
      } else if (b?.type === 'tool_result' && !b.is_error) {
        const tool = this.calls.get(b.tool_use_id)?.name
        if (tool === 'Agent' || tool === 'Task') {
          const agent = agentResultId(e, b)
          if (agent) this.agentCalls.set(agent, b.tool_use_id)
        }
        const id = text(e.tool_use_result?.taskId)
        if (id && tool === 'Monitor') this.saved.set(id, { ...this.saved.get(id), call: b.tool_use_id })
      } else if (
        e.type === 'user' &&
        b?.type === 'text' &&
        typeof b.text === 'string' &&
        b.text.startsWith('<task-notification>')
      ) {
        const id = b.text.match(/<task-id>([^<]+)<\/task-id>/)?.[1]?.trim()
        if (!id) continue
        const saved = this.saved.get(id) ?? {}
        const call = b.text.match(/<tool-use-id>([^<]+)<\/tool-use-id>/)?.[1]?.trim()
        const status = b.text.match(/<status>([^<]+)<\/status>/)?.[1]
        const event = b.text.match(/<event>([\s\S]*?)<\/event>/)?.[1]?.trim()
        if (call) saved.call = call
        if (event) saved.output = [saved.output, event].filter(Boolean).join('\n').slice(-8192)
        if (status) saved.state = status === 'completed' ? 'completed' : 'stopped'
        this.saved.set(id, saved)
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
      const call = this.calls.get(task?.tool_use_id || saved?.call || '')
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
      const state = !task
        ? saved?.state || 'history'
        : task.subtype === 'task_notification'
          ? task.status === 'completed'
            ? 'completed'
            : 'stopped'
          : task.status === 'paused'
            ? 'paused'
            : 'running'
      rows.push({
        id,
        run: task?.run_id,
        monitor,
        title,
        state,
        live: !!task,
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
