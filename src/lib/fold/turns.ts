import type { Group, Lang, Row } from './feed'

export type ProcessRow = {
  kind: 'process'
  key: number
  rows: Row[]
  duration: number
  timestamp?: number
  through?: number
}
export type TimelineRow = Row | ProcessRow

// A reply can be streaming between two tool calls. It is not a turn boundary.
export function reportingReply(row?: TimelineRow) {
  if (row?.kind === 'assistant' && !row.error && !row.completion) return row
}

export function processLabel(ms: number, lang: Lang, running = 0) {
  const label = elapsedLabel(ms, lang)
  if (!running) return label
  const commands =
    lang === 'zh'
      ? `${running} 条后台命令运行中`
      : `${running} background command${running === 1 ? '' : 's'} running`
  return label + ' · ' + commands
}

function elapsedLabel(ms: number, lang: Lang) {
  const zh = lang === 'zh'
  if (ms < 1000) return zh ? '用时不到 1秒' : 'Worked for <1s'
  const seconds = Math.round(ms / 1000)
  const parts = [
    [Math.floor(seconds / 3600), zh ? '小时' : 'h'],
    [Math.floor(seconds / 60) % 60, zh ? '分' : 'm'],
    [seconds % 60, zh ? '秒' : 's'],
  ]
  return (
    (zh ? '用时 ' : 'Worked for ') +
    parts
      .filter(([n]) => n)
      .map(([n, unit]) => `${n}${unit}`)
      .join(' ')
  )
}

// An untimed thought is a live status, never a transcript entry. The stream
// can move on without a block_stop, so only the active tail can show it.
function visible(row: Row, liveTail?: Row) {
  if (row.kind !== 'group') return true
  const live = row === liveTail && !row.ended
  return row.actions.some((a) => a.role !== 'thought' || (a.duration ?? 0) > 0 || (live && !a.done))
}

// Group snapshots are copy-on-write. Reuse their temporary live identities so
// a text delta doesn't invalidate all the tool views earlier in the same turn.
const liveSnapshots = new WeakMap<Group, Group>()
function liveGroup(row: Group) {
  let copy = liveSnapshots.get(row)
  if (!copy) {
    copy = { ...row, key: -row.key }
    liveSnapshots.set(row, copy)
  }
  return copy
}

// Work on display rows only. Tool references and edit checkpoints always point
// at the chronological source; moving a steer never changes the transcript.
function foldCompleted(rows: Row[], start: number, end: number, output: TimelineRow[]) {
  const first = rows[start]
  const last = rows[end - 1]
  // A background wakeup has no new prompt. Its work belongs to the
  // continuation, with the preceding answer providing a stable identity.
  const previous = rows[start - 1]
  const origin =
    first.kind === 'user'
      ? first
      : last.kind === 'assistant' && previous?.kind === 'assistant' && previous.completion
        ? previous
        : undefined
  if (!origin) return false
  const prompts: Row[] = []
  const work: Row[] = []
  let boundary = 0
  let split = false
  let measured: number | undefined = 0
  let afterSteer = false
  for (let i = start; i < end; i++) {
    const row = rows[i]
    // A pending steer or delegated task makes this receipt provisional.
    const interim = continuing(row)
    if (row.completion && measured != null) {
      const ms = row.completion.duration
      measured = ms != null && Number.isFinite(ms) && ms >= 0 ? measured + ms : undefined
    }
    if (interim) split = true
    if (row.kind === 'user') {
      prompts.push(row)
      afterSteer = !!row.steer
      continue
    }
    if (!visible(row)) continue
    if (afterSteer) {
      // A final receipt can cross a last-moment steer. Keep the existing
      // reply available until another assistant block actually follows it.
      boundary = work.length
      afterSteer = false
    }
    work.push(row)
    if (row.kind === 'group' || row.kind === 'notice' || interim) boundary = work.length
  }
  if (!boundary || (boundary === work.length && !last.completion)) return false
  const endTime = last.through ?? last.timestamp
  const elapsed = first.timestamp != null && endTime != null ? endTime - first.timestamp : 0
  // A single receipt omits work before a continuation. Undated records
  // stay in chronological order, including any intervening user messages.
  const duration = split && elapsed > 0 ? elapsed : (last.completion && measured) || elapsed
  if (duration <= 0 || !Number.isFinite(duration)) return false
  const details = work.slice(0, boundary)
  const until = details.findLast((row) => row.through != null || row.timestamp != null)
  for (const prompt of prompts) output.push(prompt)
  output.push({
    kind: 'process',
    key: -origin.key,
    rows: details,
    duration,
    timestamp: details.find((row) => row.timestamp != null)?.timestamp,
    through: until?.through ?? until?.timestamp,
  })
  for (let i = boundary; i < work.length; i++) output.push(work[i])
  return true
}

// A live receipt is authoritative. Replayed transcripts only have the
// pending-work marker on the assistant block.
function continuing(row: Row) {
  return row.completion
    ? !!row.completion.more
    : row.kind === 'assistant' && row.progressOnly === 'continuation'
}

// Feed reports the first modified source row, including late tool results.
// Reuse completed turns before it, without traversing their hidden actions.
export class TurnTimeline {
  private ranges: { end: number; offset: number }[] = []
  private output: TimelineRow[] = []
  private live = false

  update(rows: Row[], changed: number, busy: boolean, embedded = false) {
    if (embedded) return rows.filter((row) => visible(row, busy ? rows.at(-1) : undefined))
    const tail = this.ranges.at(-1)
    if (tail?.end === rows.length && changed === rows.length && (!this.live || busy)) {
      return this.output.slice()
    }
    this.live = busy
    // A newly discovered queued_command can turn a regular user row into a
    // steer, joining two adjacent ranges. Revisit the boundary itself too.
    while (this.ranges.length && this.ranges.at(-1)!.end >= changed) {
      this.output.length = this.ranges.pop()!.offset
    }
    let start = this.ranges.at(-1)?.end ?? 0
    // The CLI goes idle between a launch receipt and a task wakeup. Preserve
    // the live suffix across that gap, including when another user turn starts.
    let pending = false
    const emit = (end: number, live = false) => {
      if (end === start) return
      this.ranges.push({ end, offset: this.output.length })
      if (live || !foldCompleted(rows, start, end, this.output)) {
        const liveTail = live ? rows.at(-1) : undefined
        for (let i = start; i < end; i++) {
          const row = rows[i]
          if (!visible(row, liveTail)) continue
          this.output.push(live && row.kind === 'group' ? liveGroup(row) : row)
        }
      }
      start = end
      pending = false
    }
    for (let i = start; i < rows.length; i++) {
      const row = rows[i]
      // Automatic compaction belongs to the running turn. Manual /compact
      // must not pull the previous answer into a collapsed process on replay.
      const separate = row.kind === 'notice' && (row.text !== 'compact_boundary' || row.manualCompact)
      // A steer can only join an existing user prompt, never a task receipt.
      if ((row.kind === 'user' && (!row.steer || rows[start].kind !== 'user')) || separate) {
        emit(i, pending || (row.kind === 'notice' && !!row.interrupted))
      }
      // A historical log may end between the progress text and its tool.
      // A real receipt takes precedence over the earlier progress marker.
      if (row.completion) pending = !!row.completion.more
      else if (row.kind === 'assistant') pending = !!row.progressOnly
      if (separate || (row.completion && !pending)) emit(i + 1)
    }
    // A live report can be followed by more tools. Fold only after a final
    // receipt or a completed historical turn, never on the first text delta.
    emit(rows.length, busy || pending)
    return this.output.slice()
  }
}

// There is no reason to make the user expand two controls for one list.
export function directTools(row: ProcessRow) {
  const child = row.rows[0]
  if (row.rows.length !== 1 || child.kind !== 'group') return
  const tools = child.actions.filter((item) => item.role !== 'thought')
  return tools.length ? tools : undefined
}

export function disclosureKeys(rows: TimelineRow[]) {
  const keys: number[] = []
  for (const row of rows) {
    if (row.kind === 'process') {
      keys.push(row.key)
      if (directTools(row)) continue
    }
    for (const child of row.kind === 'process' ? row.rows : [row]) {
      if (child.kind === 'group' && child.actions.some((a) => a.role !== 'thought')) keys.push(child.key)
    }
  }
  return keys
}
