import { isAgent, isWorkflow } from './agents'

type Call = { name: string; title?: string; command?: string }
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
  private saved = new Map<string, Saved>()
  private count = 0
  private first: unknown
  private last: unknown

  private record(e: any) {
    if (e.type !== 'user' && e.type !== 'assistant') return
    const content = e.message?.content
    const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }]
    for (const b of blocks) {
      if (b?.type === 'tool_use' && b.id) {
        this.calls.set(b.id, {
          name: b.name,
          title: text(b.input?.description),
          command: text(b.input?.command),
        })
      } else if (b?.type === 'tool_result' && !b.is_error) {
        const id = text(e.tool_use_result?.taskId)
        if (id && this.calls.get(b.tool_use_id)?.name === 'Monitor')
          this.saved.set(id, { ...this.saved.get(id), call: b.tool_use_id })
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
