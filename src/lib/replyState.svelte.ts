import { t, ui } from './session.svelte'
import { fromStore } from 'svelte/store'

type Phase =
  | 'connecting'
  | 'approval'
  | 'stopping'
  | 'compacting'
  | 'retry'
  | 'thinking'
  | 'responding'
  | 'reporting'
  | 'tool'
  | 'waiting'
  | 'idle'

export type ReplyState = { kind: Phase; label: string }

// The progress component owns the quiet clock. Tools own their captions.
export function replyState(stage: string, retry?: string): ReplyState {
  if (retry) return { kind: 'retry', label: retry }
  switch (stage) {
    case 'requesting':
      return { kind: 'thinking', label: t('正在思考…', 'Thinking…') }
    case 'reporting':
      return { kind: 'reporting', label: t('正在汇报…', 'Reporting…') }
    case 'streaming':
    case 'responding':
      return { kind: 'responding', label: t('正在回复…', 'Responding…') }
    case 'waiting':
      return { kind: 'waiting', label: '' }
    case 'tool_use':
    case 'tool_running':
      return { kind: 'tool', label: '' }
    default:
      return { kind: 'idle', label: t('正在等待回复…', 'Waiting for a reply…') }
  }
}

export function createReplyStatus() {
  const app = $derived(ui.app)
  const connecting = $derived(app.status === 'starting' && app.connectingSend)
  const approval = $derived(!!app.approvals.length)
  // Only an explicit prompt needs a connection notice. Continue stays in
  // the requesting stage until the resumed turn emits its own activity.
  const priority = $derived.by((): ReplyState | undefined => {
    if (connecting)
      return connecting.kind === 'prompt'
        ? { kind: 'connecting', label: t('正在连接 Claude Code…', 'Connecting to Claude Code…') }
        : undefined
    if (approval) return { kind: 'approval', label: t('等待你的选择', 'Waiting for you') }
    if (app.stopping) return { kind: 'stopping', label: t('正在停止…', 'Stopping…') }
    if (app.activity === 'compacting')
      return { kind: 'compacting', label: t('正在压缩上下文…', 'Compacting…') }
    if (app.retry) return { kind: 'retry', label: app.retry }
  })
  const clock = $derived(fromStore(app.progress.clock))
  const waiting = $derived(app.busy && !app.foregroundCommand && clock.current.phase === 'waiting')

  // Debounce brief CLI handoffs, but never delay output or a priority state.
  let stage = $state('requesting')
  $effect(() => {
    if (!app.busy) {
      stage = 'requesting'
      return
    }
    const next = app.activity || 'requesting'
    if (next === stage || next === 'compacting') return
    if (next === 'streaming' || next === 'responding') {
      stage = next
      return
    }
    const timer = window.setTimeout(() => (stage = next), 120)
    return () => clearTimeout(timer)
  })
  return {
    get visible() {
      return (app.busy && !approval) || !!connecting
    },
    get priority() {
      return priority
    },
    current(reporting: boolean) {
      return priority ?? replyState(waiting ? 'waiting' : reporting ? 'reporting' : stage)
    },
  }
}

export type ReplyStatusSource = ReturnType<typeof createReplyStatus>
