type Outcome = 'completed' | 'failed' | 'stopped'
export type TaskState = Outcome | 'history' | 'running' | 'paused'
export type RunState = TaskState | 'queued' | 'cached' | 'skipped'

// A saved launch or progress report carries no proof that a process is
// still running. Only a current CLI task can supply that information.
export function reportedState(status: unknown): Outcome | 'paused' | undefined {
  switch (status) {
    case 'done':
    case 'completed':
      return 'completed'
    case 'failed':
    case 'error':
      return 'failed'
    case 'stopped':
    case 'killed':
    case 'cancelled':
    case 'canceled':
    case 'interrupted':
    case 'aborted':
      return 'stopped'
    case 'paused':
      return 'paused'
  }
}

export function taskState(task: any, saved?: RunState): TaskState {
  const state = reportedState(task.status)
  if (state) return state
  if (task.subtype !== 'task_notification') return 'running'
  return task.error || task.is_error ? 'failed' : (reportedState(saved) ?? 'history')
}

// Replayed system events can supplement a launch receipt even after the
// live task index is gone. Never infer a new run from an old event.
export function savedTaskState(event: any) {
  if (event.subtype === 'task_updated') return reportedState(event.patch?.status ?? event.status)
  if (event.subtype === 'task_notification') {
    const state = taskState(event)
    if (state !== 'history') return state
  }
}

// Avoid assigning a message-level receipt to a sibling in a batch.
export function toolReceipt(event: any, block: any) {
  return (
    block.tool_use_result ??
    block.toolUseResult ??
    (event.message?.content?.length === 1 ? (event.tool_use_result ?? event.toolUseResult) : undefined)
  )
}

export function resultState(block: any, result: any): TaskState | undefined {
  const status = result?.status ?? block.status
  const state = reportedState(status)
  if (state === 'stopped' || result?.stoppedByUser || result?.interrupted) return 'stopped'
  if (
    block.is_error ||
    result?.is_error ||
    result?.isError ||
    result?.error ||
    result?.success === false
  ) {
    // A cancelled tool call can arrive as an is_error result with only the
    // CLI's interruption marker. Do not search arbitrary output for keywords.
    const content = Array.isArray(block.content) ? block.content[0]?.text : block.content
    if (
      typeof content === 'string' &&
      /^(?:\[Request interrupted by user(?: for tool use)?\]|Interrupted|已中断|(?:stopped|cancelled|canceled) by (?:the )?user\.?)$/i.test(
        content.trim(),
      )
    )
      return 'stopped'
    return 'failed'
  }
  return state ?? (status == null ? undefined : 'history')
}

export function taskNotice(text: unknown) {
  if (typeof text !== 'string' || !text.startsWith('<task-notification>')) return
  // Monitor output and agent answers may themselves contain status tags.
  const header = text.split(/<(?:event|result)>/, 1)[0]
  return {
    id: header.match(/<task-id>([^<]+)<\/task-id>/)?.[1]?.trim(),
    call: header.match(/<tool-use-id>([^<]+)<\/tool-use-id>/)?.[1]?.trim(),
    state: reportedState(header.match(/<status>([^<]+)<\/status>/)?.[1]?.trim()),
  }
}

// Saved sessions have no live task snapshots. Reconstruct only the intervals
// between asynchronous launches and their receipts, never a live task.
export function restoreTaskProgress(events: any[]) {
  const pending = new Map<string, string>()
  const monitors = new Map<string, string>()
  const monitorCalls = new Set<string>()
  for (const event of events) {
    if (event.parent_tool_use_id || event.isSidechain) continue
    if (event.type === 'assistant') {
      if (pending.size) event.ccgPendingWork = 'continuation'
      else if (monitors.size) event.ccgPendingWork = 'monitor'
      const blocks = event.message?.content
      if (Array.isArray(blocks))
        for (const b of blocks)
          if (b?.type === 'tool_use' && b.name === 'Monitor' && b.id) monitorCalls.add(b.id)
      continue
    }
    const content =
      event.type === 'user'
        ? event.message?.content
        : event.attachment?.commandMode === 'task-notification'
          ? event.attachment.prompt
          : undefined
    if (!content) continue
    const blocks = typeof content === 'string' ? [{ text: content }] : content
    if (!Array.isArray(blocks)) continue
    for (const block of blocks) {
      if (block?.type === 'tool_result') {
        if (block.is_error) continue
        const receipt = toolReceipt(event, block)
        const call = block.tool_use_id
        if (receipt?.taskId && monitorCalls.has(call)) monitors.set(receipt.taskId, call)
        else if (receipt?.backgroundTaskId) pending.set(receipt.backgroundTaskId, call)
        else if (receipt?.isAsync || receipt?.status === 'async_launched') {
          const id = event.agentId || (receipt.taskType === 'local_workflow' && receipt.taskId)
          if (id) pending.set(id, call)
        }
      } else if (pending.size || monitors.size) {
        const notice = taskNotice(block?.text)
        if (!notice || notice.state === 'paused') continue
        // A monitor can send many output events before its terminal receipt.
        if (!notice.state && block.text.includes('<event>')) continue
        for (const jobs of [pending, monitors]) {
          if (notice.id && jobs.delete(notice.id)) break
          if (notice.call) {
            for (const [id, call] of jobs) if (call === notice.call) jobs.delete(id)
          }
        }
      }
    }
  }
  return events
}
