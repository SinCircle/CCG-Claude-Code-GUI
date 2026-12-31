import { invoke } from '@tauri-apps/api/core'
import type { AgentView } from './agents'
import { messageFor, newId, type Lang, type Prompt } from './claude'
import { isToolUse, mainTurnEvent } from './streamProgress'
import { failureDetail, failureLabel, turnFailed } from './turnFailure'

type Options = {
  cwd: string
  resume: string | null
  model: string | null
  permission: string
  effort: string | null
  promptKeys: string[]
}

// A manual fork has its own CLI connection. Only its AgentView, permission
// requests and final receipt cross back into the parent workspace.
export class Subtask {
  readonly id = newId()
  row = $state.raw<AgentView>()!
  approvals = $state.raw<any[]>([])
  private initialized = false
  private watchdog?: number
  private launch?: Promise<unknown>
  private prompt?: Prompt

  constructor(
    readonly generation: number,
    prompt: Prompt,
    private lang: Lang,
    private onApproval: () => void,
    private onFinish: () => void,
  ) {
    this.prompt = prompt
    this.row = {
      key: this.id,
      taskId: this.id,
      title: prompt.text.replace(/\s+/g, ' ').slice(0, 72),
      prompt: prompt.text,
      status: 'running',
      background: true,
      started: Date.now(),
      events: [],
      toolCount: 0,
    }
  }

  get running() {
    return this.row.status === 'running'
  }

  start(options: Options) {
    this.watchdog = window.setTimeout(
      () => this.fail(this.lang === 'zh' ? 'Claude Code 启动超时' : 'Claude Code startup timed out'),
      30000,
    )
    this.launch = invoke('start_cli', {
      ...options,
      generation: this.generation,
      fork: !!options.resume,
      subtask: true,
    })
    void this.launch.catch((error) => this.fail(error))
  }

  private send(message: unknown) {
    return invoke('send_cli', { generation: this.generation, message })
  }

  async reply(request: any, response: unknown) {
    if (!this.running || !this.approvals.includes(request)) return
    await this.send(response)
    this.approvals = this.approvals.filter((req) => req !== request)
  }

  consume(m: any) {
    if (!this.running || m.isReplay) return
    if (m.type === 'ccg_error' || m.type === 'ccg_exit') return this.fail(m.error)
    if (m.type === 'control_response' && m.response?.request_id === 'ccg-init') {
      if (this.initialized || !this.prompt) return
      if (m.response.subtype !== 'success') return this.fail(m.response.error)
      this.initialized = true
      clearTimeout(this.watchdog)
      const message = messageFor(this.prompt, newId(), '')
      this.prompt = undefined
      void this.send(message).catch((error) => this.fail(error))
      return
    }
    if (m.type === 'control_request') {
      if (m.request?.subtype !== 'can_use_tool') {
        void this.send({
          type: 'control_response',
          response: { subtype: 'error', request_id: m.request_id, error: 'Unsupported host request' },
        }).catch((error) => this.fail(error))
        return
      }
      this.approvals = [...this.approvals, { ...m, ccgSubtask: this.id }]
      this.onApproval()
      return
    }
    if (m.type === 'control_cancel_request') {
      this.approvals = this.approvals.filter((req) => req.request_id !== m.request_id)
      return
    }
    if (!mainTurnEvent(m)) return
    if (m.type === 'result') {
      if (turnFailed(m)) this.finish('failed', failureDetail(m) || failureLabel(m.subtype, this.lang))
      else this.finish('completed', m.result)
      return
    }
    if (m.type === 'system' && m.subtype === 'init') {
      this.row = { ...this.row, model: m.model }
      return
    }
    // Keep canonical blocks rather than retaining a second copy of every
    // token. Embedded timelines replay them just like native agent archives.
    if (m.type !== 'user' && m.type !== 'assistant' && m.type !== 'tool_progress') return
    const content = m.message?.content
    const calls = Array.isArray(content) ? content.filter((b) => isToolUse(b.type)) : []
    const last = calls.at(-1)
    this.row.events.push({ ...m, ccgReceivedAt: Date.now() })
    this.row = {
      ...this.row,
      lastTool: m.tool_name ?? last?.name,
      toolCount: this.row.toolCount + calls.length,
    }
  }

  private fail(error: unknown) {
    this.finish(
      'failed',
      failureDetail({ error: String(error || '') }) || failureLabel('ccg_exit', this.lang),
    )
  }

  stop() {
    this.finish('stopped')
  }

  private finish(status: 'completed' | 'failed' | 'stopped', output?: string) {
    if (!this.running) return
    clearTimeout(this.watchdog)
    this.prompt = undefined
    this.approvals = []
    this.row = {
      ...this.row,
      status,
      error: status === 'failed',
      output,
      lastTool: undefined,
      usage: { duration_ms: Date.now() - this.row.started!, tool_uses: this.row.toolCount },
    }
    // A user can click stop before start_cli has even registered its process.
    void this.launch?.then(() => invoke('stop_cli', { generation: this.generation })).catch(() => {})
    this.onFinish()
  }
}
