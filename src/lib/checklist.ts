import { eventTime } from './fold/time'

// Foreground checklist tools are distinct from the CLI's background task events.
export type ChecklistItem = {
  id: string
  subject: string
  status: 'pending' | 'in_progress' | 'completed'
  description?: string
  activeForm?: string
  owner?: string
  blockedBy?: string[]
  started?: number
  duration_ms?: number
}

type Items = Map<string, ChecklistItem>
const tools = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TodoWrite'])
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const idOf = (v: unknown) => (typeof v === 'number' ? String(v) : text(v))
const ids = (v: unknown) => (Array.isArray(v) ? v.map(idOf).filter(Boolean) : [])
const validStatus = (s: unknown): s is ChecklistItem['status'] =>
  s === 'pending' || s === 'in_progress' || s === 'completed'

function details(item: ChecklistItem, fields: any) {
  for (const key of ['description', 'activeForm', 'owner'] as const) {
    if (fields[key] === undefined) continue
    if (text(fields[key])) item[key] = text(fields[key])
    else delete item[key]
  }
}

// JSONL replay strips toolUseResult metadata. TaskList still carries the CLI's
// readable snapshot, e.g. "#2 [pending] Review (Sam) [blocked by #1, #3]".
function readList(output: string, items: Items) {
  if (/^No tasks found\.?$/i.test(output)) return []
  const rows = []
  for (const line of output.split(/\r?\n/)) {
    const match = /^#(\S+) \[(pending|in_progress|completed)\] (.+)$/.exec(line)
    if (!match) return // An unfamiliar or truncated snapshot must not clear the list.
    const [, id, status, label] = match
    const blocked = label.match(/ \[blocked by (#[^\]]+)\]$/i)
    const blockedBy = blocked?.[1].split(/,\s*/).map((s) => s.slice(1)) ?? []
    const name = blocked ? label.slice(0, blocked.index) : label
    const owner = name !== items.get(id)?.subject && name.match(/ \(([^()]+)\)$/)
    rows.push({
      id,
      status,
      subject: owner ? name.slice(0, owner.index) : name,
      owner: owner ? owner[1] : '',
      blockedBy,
    })
  }
  return rows
}

function timing(item: ChecklistItem, previous?: ChecklistItem, at?: number) {
  if (item.status === 'in_progress') {
    item.started = previous?.started ?? at
    delete item.duration_ms
  } else {
    if (item.status === 'completed' && previous?.started != null && at != null)
      item.duration_ms = Math.max(0, at - previous.started)
    else if (item.status === 'completed' && previous?.duration_ms != null)
      item.duration_ms = previous.duration_ms
    else delete item.duration_ms
    delete item.started
  }
}

function replace(items: Items, rows: unknown, legacy: boolean, at?: number) {
  if (!Array.isArray(rows)) return
  const snapshot: Items = new Map()
  for (const [index, row] of rows.entries()) {
    const id = idOf(row?.id) || (legacy ? String(index + 1) : '')
    const subject = text(legacy ? row?.content : row?.subject)
    if (!id || !subject || !validStatus(row.status)) return
    const item: ChecklistItem = { id, subject, status: row.status }
    const old = legacy ? undefined : items.get(id)
    // TaskList omits the detail fields even in structured output.
    if (old?.description) item.description = old.description
    if (old?.activeForm) item.activeForm = old.activeForm
    details(item, row)
    if (Array.isArray(row.blockedBy)) item.blockedBy = ids(row.blockedBy)
    const prior = items.get(id)
    timing(item, legacy && prior?.subject !== subject ? undefined : prior, at)
    snapshot.set(id, item)
  }
  items.clear()
  for (const [id, item] of snapshot) items.set(id, item)
}

function update(items: Items, input: any, receipt: any, output: string, at?: number) {
  const match = /^Updated task #(\S+)(?:\s|$)/i.exec(output)
  if (receipt?.success !== true && !match) return
  const id = idOf(receipt?.taskId ?? match?.[1] ?? input.taskId)
  if (!id || (input.taskId != null && idOf(input.taskId) !== id)) return
  const status = receipt?.statusChange?.to ?? input.status
  if (status === 'deleted') {
    items.delete(id)
    for (const item of items.values()) {
      if (item.blockedBy) item.blockedBy = item.blockedBy.filter((other) => other !== id)
    }
    return
  }
  const item = items.get(id)
  if (!item) return
  if (validStatus(status)) {
    item.status = status
    timing(item, item, at)
  }
  if (text(input.subject)) item.subject = text(input.subject)
  details(item, input)
  if (Array.isArray(input.addBlockedBy)) {
    item.blockedBy = [...(item.blockedBy ?? []), ...ids(input.addBlockedBy)]
  }
  for (const other of ids(input.addBlocks)) {
    const dependent = items.get(other)
    if (dependent) dependent.blockedBy = [...(dependent.blockedBy ?? []), id]
  }
}

export class ChecklistIndex {
  private items: Items = new Map()
  private pending = new Map<string, { name: string; input: any }>()
  private seen = new Set<string>()
  private first: unknown
  private last: unknown
  private count = 0
  private snapshot: ChecklistItem[] = []

  update(events: readonly any[]): ChecklistItem[] {
    const { items, pending, seen } = this
    if (this.count && (events[0] !== this.first || events[this.count - 1] !== this.last)) {
      items.clear()
      pending.clear()
      seen.clear()
      this.snapshot = []
      this.count = 0
    }
    this.first = events[0]
    this.last = events.at(-1)
    let changed = false
    for (; this.count < events.length; this.count++) {
      const event = events[this.count]
      if (
        event?.parent_tool_use_id ||
        event?.parentToolUseId ||
        event?.isSidechain ||
        event?.agentId ||
        event?.agent_id ||
        event?.error
      )
        continue
      const blocks = event?.message?.content
      if (!Array.isArray(blocks)) continue
      if (event.type === 'assistant') {
        for (const b of blocks) {
          if (b?.type !== 'tool_use' || !tools.has(b.name) || !b.id || seen.has(b.id)) continue
          seen.add(b.id)
          pending.set(b.id, { name: b.name, input: b.input ?? {} })
        }
        continue
      }
      if (event.type !== 'user') continue
      for (const block of blocks) {
        if (block?.type !== 'tool_result') continue
        const call = pending.get(block.tool_use_id)
        if (!call) continue
        // Commit only once and only after a successful matching receipt. Stream
        // previews, permission prompts and unanswered calls are not mutations.
        pending.delete(block.tool_use_id)
        const { name, input } = call
        const receipt =
          block.tool_use_result ??
          (blocks.length === 1 ? (event.tool_use_result ?? event.toolUseResult) : undefined)
        if (block.is_error || receipt?.success === false || receipt?.error) continue
        const output = Array.isArray(block.content)
          ? block.content
              .map((part: any) => text(part?.text))
              .filter(Boolean)
              .join('\n')
          : text(block.content)
        if (/^(?:<tool_use_error>|Error:|Task not found)/i.test(output)) continue
        changed = true
        const at = eventTime(event.timestamp) ?? event.ccgReceivedAt
        if (name === 'TaskList') {
          replace(items, receipt?.tasks ?? readList(output, items), false, at)
        } else if (name === 'TodoWrite') {
          replace(items, receipt?.newTodos ?? input.todos, true, at)
        } else if (name === 'TaskUpdate') {
          update(items, input, receipt, output, at)
        } else {
          const created = receipt?.task
          const match = /^Task #(\S+) created successfully:\s*([\s\S]*)$/i.exec(output)
          const id = idOf(created?.id ?? match?.[1])
          const subject = text(created?.subject) || text(match?.[2]) || text(input.subject)
          if (!id || !subject) continue
          const item: ChecklistItem = { id, subject, status: 'pending' }
          details(item, input)
          if (created) details(item, created)
          items.set(id, item)
        }
      }
    }
    if (!changed) return this.snapshot
    this.snapshot = Array.from(items.values(), (item) => ({ ...item }))
    for (const item of this.snapshot) {
      if (item.blockedBy) {
        item.blockedBy = [...new Set(item.blockedBy)].filter(
          (id) => id !== item.id && items.get(id)?.status !== 'completed',
        )
      }
    }
    return this.snapshot
  }
}

// An old in_progress entry is a reminder, not evidence that a process is
// still running. Its wall clock must not restart on resume or a later turn.
export function currentChecklist(items: ChecklistItem[], turnStart?: number) {
  const stale = (item: ChecklistItem) =>
    item.started != null && (turnStart == null || item.started < turnStart)
  if (!items.some(stale)) return items
  return items.map((item) => (stale(item) ? { ...item, started: undefined } : item))
}

export function checklist(events: readonly any[]): ChecklistItem[] {
  return new ChecklistIndex().update(events)
}
