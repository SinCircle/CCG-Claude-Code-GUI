import { isAgent, isWorkflow } from './agents'
import type { Job } from './jobs'
import { reportedState } from './taskState'
import type { SideTab } from './session.svelte'

type Tasks = Record<string, any>

function stepState(state: unknown) {
  return state === 'start' || state === 'progress' ? 'running' : (reportedState(state) ?? state)
}

// CLI progress snapshots refresh clocks, usage and heartbeat fields even
// when nothing has changed in the workflow. Compare the visible steps only.
function changedSteps(previous: any[], current: any[]) {
  if (previous === current) return false
  if (previous.length !== current.length) return true
  return current.some((step, i) => {
    const old = previous[i]
    return (
      step?.type !== old?.type ||
      step?.index !== old?.index ||
      step?.title !== old?.title ||
      step?.label !== old?.label ||
      step?.phaseIndex !== old?.phaseIndex ||
      stepState(step?.state) !== stepState(old?.state) ||
      !!step?.cached !== !!old?.cached ||
      !!step?.skipped !== !!old?.skipped ||
      step?.lastToolName !== old?.lastToolName ||
      step?.toolCalls !== old?.toolCalls
    )
  })
}

function hasProgress(old: any, task: any) {
  if (old === task) return false
  // task_updated and task_notification can both announce the same completion.
  if (task.subtype === 'task_notification') return old?.subtype !== 'task_notification'
  // An existing background snapshot can retain its original start subtype.
  if (task.subtype === 'task_started' && (!old || !task.inSnapshot || old.run_id !== task.run_id))
    return false
  if (task.status === 'paused' && old?.status !== 'paused') return true
  if (isWorkflow(task) && Array.isArray(task.workflow_progress)) {
    return changedSteps(old?.workflow_progress ?? [], task.workflow_progress)
  }
  return !!(
    (task.summary && task.summary !== old?.summary && task.summary !== old?.description) ||
    (task.error && task.error !== old?.error) ||
    (task.last_tool_name && task.last_tool_name !== old?.last_tool_name) ||
    task.usage?.tool_uses > (old?.usage?.tool_uses ?? 0)
  )
}

// Use the existing job index to tell Monitor from Bash. Both can have
// task_type=local_bash, and a workflow's own workers never belong in Agents.
export function taskUpdates(previous: Tasks, current: Tasks, jobs: readonly Job[]) {
  const updates = new Set<SideTab>()
  for (const [id, task] of Object.entries(current)) {
    if (!hasProgress(previous[id], task)) continue
    if (isWorkflow(task) || task.workflow_run_id || task.workflowRunId) updates.add('workflows')
    else if (isAgent(task)) updates.add('agents')
    else {
      const job = jobs.find((j) => j.id === id)
      if (job) updates.add(job.monitor ? 'monitor' : 'tasks')
    }
  }
  return updates
}

export function newMonitorOutput(previous: readonly Job[], current: readonly Job[]) {
  return current.some(
    (job) =>
      job.monitor && job.output && job.output !== previous.find((old) => old.id === job.id)?.output,
  )
}
