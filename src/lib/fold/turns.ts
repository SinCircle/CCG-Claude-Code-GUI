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

// The first visible prose starts reporting. It is not a turn boundary.
export function reportingReply(row?: TimelineRow) {
  if (row?.kind === 'assistant' && !row.error && !row.completion) return row
}

export function processLabel(ms: number, lang: Lang) {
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
function foldWork(rows: Row[], start: number, end: number, reporting: boolean) {
  const first = rows[start]
  const last = rows[end - 1]
  if (first.kind !== 'user') return
  const prompts: Row[] = []
  const work: Row[] = []
  let boundary = 0
  let split = false
  let measured: number | undefined = 0
  let segmentStart = first.timestamp
  let beforePause = 0
  let afterSteer = false
  let unfinished = false
  for (let i = start; i < end; i++) {
    const row = rows[i]
    if (row.kind === 'notice' && row.interrupted) {
      // Time spent waiting for Continue is not work. Live receipts measure
      // only the new run; history can also date its hidden resume prompt.
      const stopped = row.through ?? rows[i - 1].through ?? rows[i - 1].timestamp
      if (segmentStart != null && stopped != null) beforePause += Math.max(0, stopped - segmentStart)
      segmentStart = row.resumedAt ?? rows[i + 1]?.timestamp
      measured = 0
      split = false
      unfinished = false
    } else {
      if (row.completion && measured != null) {
        const ms = row.completion.duration
        measured = ms != null && Number.isFinite(ms) && ms >= 0 ? measured + ms : undefined
      }
      if ((row.completion && i < end - 1) || row.pending === 'continuation') split = true
    }
    if (row.kind === 'user') {
      prompts.push(row)
      afterSteer = !!row.steer
      continue
    }
    if (!visible(row)) continue
    if (reporting && row.kind === 'group' && !row.ended) {
      unfinished ||= row.actions.some((a) => a.role === 'tool' && !a.depth && !a.done && !a.error)
    }
    if (afterSteer) {
      // A final receipt can cross a last-moment steer. Keep the existing
      // reply available until another assistant block actually follows it.
      boundary = work.length
      afterSteer = false
    }
    work.push(row)
    // Waiting for a worker makes this a progress update. A passive monitor
    // can still be shutting down while Claude delivers the complete report.
    if (row.kind === 'group' || row.kind === 'notice' || row.pending === 'continuation')
      boundary = work.length
  }
  if (!boundary || unfinished) return
  // A late notification with no reply cannot supersede an existing answer.
  if (
    boundary === work.length &&
    (!last.completion || work.some((row) => row.kind === 'assistant' && row.completion && !row.pending))
  )
    return
  // Freeze the provisional label at the start of the report. The final
  // receipt can supply a more accurate duration without remounting the row.
  const endTime = reporting ? work[boundary]?.timestamp : (last.through ?? last.timestamp)
  if (reporting && endTime == null) return
  const elapsed = segmentStart != null && endTime != null ? Math.max(0, endTime - segmentStart) : 0
  // A single receipt omits work before a continuation. Undated records
  // stay in chronological order, including any intervening user messages.
  const duration =
    beforePause + (split && elapsed > 0 ? elapsed : (last.completion && measured) || elapsed)
  if (duration <= 0 || !Number.isFinite(duration)) return
  const details = work.slice(0, boundary)
  const until = details.findLast((row) => row.through != null || row.timestamp != null)
  const process: ProcessRow = {
    kind: 'process',
    key: -first.key,
    rows: details,
    duration,
    timestamp: details.find((row) => row.timestamp != null)?.timestamp,
    through: until?.through ?? until?.timestamp,
  }
  return { prefix: [...prompts, process], reply: work.slice(boundary) }
}

// Feed reports the first modified source row, including late tool results.
// Reuse completed turns before it, without traversing their hidden actions.
export class TurnTimeline {
  private ranges: { end: number; offset: number }[] = []
  private output: TimelineRow[] = []
  private live = false
  private report?: { start: number; from: number; prefix: TimelineRow[] }

  update(rows: Row[], changed: number, busy: boolean, embedded = false) {
    if (embedded) return rows.filter((row) => visible(row, busy ? rows.at(-1) : undefined))
    const tail = this.ranges.at(-1)
    if (tail?.end === rows.length && changed === rows.length && (!this.live || busy)) {
      return this.output.slice()
    }
    this.live = busy
    const previous = this.report
    this.report = undefined
    // A newly discovered queued_command can turn a regular user row into a
    // steer, joining two adjacent ranges. Revisit the boundary itself too.
    while (this.ranges.length && this.ranges.at(-1)!.end >= changed) {
      this.output.length = this.ranges.pop()!.offset
    }
    let start = this.ranges.at(-1)?.end ?? 0
    // The CLI goes idle between a launch receipt and a task wakeup. Preserve
    // the live suffix across that gap, including when another user turn starts.
    let pending = false
    let answered = false
    let reportEnd = 0
    const emit = (end: number, live = false) => {
      if (end === start) return
      this.ranges.push({ end, offset: this.output.length })
      const liveTail = live ? rows.at(-1) : undefined
      // Only the work before the latest report is eligible. A fresh mount
      // during a subsequent tool call must produce the same layout.
      const foldEnd = live ? (busy && !pending && end === rows.length ? reportEnd : 0) : end
      let cursor = start
      // A text delta must not rebuild the review or restart the fold. If
      // tools resume, keep the prefix in place and show new work below it.
      if (
        live &&
        previous?.start === start &&
        previous.from <= changed &&
        previous.from < foldEnd &&
        rows.slice(previous.from, foldEnd - 1).every((r) => r.kind === 'assistant')
      ) {
        this.report = previous
        this.output.push(...previous.prefix)
        cursor = previous.from
      } else if (foldEnd > start) {
        const folded = foldWork(rows, start, foldEnd, live)
        if (folded) {
          const { prefix, reply } = folded
          if (live) this.report = { start, from: rows.lastIndexOf(reply[0], foldEnd - 1), prefix }
          for (const row of prefix) this.output.push(row)
          for (const row of reply) this.output.push(row)
          cursor = foldEnd
        }
      }
      for (let i = cursor; i < end; i++) {
        const row = rows[i]
        if (!visible(row, liveTail)) continue
        this.output.push(live && row.kind === 'group' ? liveGroup(row) : row)
      }
      start = end
      pending = false
      answered = false
      reportEnd = 0
    }
    for (let i = start; i < rows.length; i++) {
      const row = rows[i]
      // Continue has no visible prompt. Keep the stop in the original range
      // so the next reply can finish it, even after caching the idle state.
      // A real prompt instead leaves the interrupted work visible as-is.
      if (row.kind === 'notice' && row.interrupted && rows[start].kind === 'user' && !answered) {
        pending = true
        reportEnd = 0
        continue
      }
      // Automatic compaction belongs to the running turn. Manual /compact
      // must not pull the previous answer into a collapsed process on replay.
      const separate = row.kind === 'notice' && (row.text !== 'compact_boundary' || row.manualCompact)
      // A steer can only join an existing user prompt, never a task receipt.
      if ((row.kind === 'user' && (!row.steer || answered || rows[start].kind !== 'user')) || separate) {
        emit(i, pending)
      }
      // A CLI result ends one invocation, not necessarily the user's task.
      // Automatic wakeups stay in this range until the next real prompt.
      if (row.completion || row.kind === 'assistant') {
        pending = !!row.pending
        answered = !!row.completion && !pending
        if (busy) reportEnd = !pending && reportingReply(row) ? i + 1 : 0
      }
      if (separate) emit(i + 1)
    }
    // Workers and unconsumed steers still own their progress messages.
    emit(rows.length, pending || (busy && !rows.at(-1)?.completion))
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
