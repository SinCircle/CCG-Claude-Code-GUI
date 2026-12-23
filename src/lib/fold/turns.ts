import type { Group, Lang, Row } from './feed'

export type ProcessRow = {
  kind: 'process'
  key: number
  rows: Row[]
  duration?: number
  timestamp?: number
  through?: number
}
export type TimelineRow = Row | ProcessRow

// Feed only emits prose once there is actual text. A reporting reply is
// still streaming, even though its preceding work can already be folded.
export function reportingReply(row?: TimelineRow) {
  if (row?.kind === 'assistant' && !row.error && !row.completion) return row
}

export function processLabel(ms: number | undefined, lang: Lang, running = 0) {
  const label = elapsedLabel(ms, lang)
  if (!running) return label
  const commands =
    lang === 'zh'
      ? `${running} 条后台命令运行中`
      : `${running} background command${running === 1 ? '' : 's'} running`
  return label + ' · ' + commands
}

function elapsedLabel(ms: number | undefined, lang: Lang) {
  const zh = lang === 'zh'
  if (!ms || ms < 0 || !Number.isFinite(ms)) return zh ? '工作过程' : 'Work details'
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
function project(rows: Row[], start: number, end: number, complete: boolean, output: TimelineRow[]) {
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
  if (!complete || !origin) {
    const liveTail = complete ? undefined : rows.at(-1)
    for (let i = start; i < end; i++) {
      const row = rows[i]
      if (!visible(row, liveTail)) continue
      // Inspecting a running tool is temporary. Retire only its disclosure
      // at completion, whether it ends up standalone or inside a process.
      output.push(!complete && row.kind === 'group' ? liveGroup(row) : row)
    }
    return
  }
  const work: Row[] = []
  let boundary = 0
  let hasActivity = false
  let split = false
  let measured: number | undefined = 0
  let afterSteer = false
  for (let i = start; i < end; i++) {
    const row = rows[i]
    // Only a pending steer makes an earlier reply provisional.
    const interim = row.completion?.more
    if (row.completion && measured != null) {
      const ms = row.completion.duration
      measured = ms != null && ms >= 0 ? measured + ms : undefined
    }
    if (interim) {
      split = true
      hasActivity = true
    }
    if (row.kind === 'user') {
      output.push(row)
      afterSteer = !!row.steer
      continue
    }
    if (!visible(row)) continue
    if (afterSteer) {
      // A final receipt can cross a last-moment steer. Keep the existing
      // reply available until another assistant block actually follows it.
      if (work.length) hasActivity = true
      boundary = work.length
      afterSteer = false
    }
    work.push(row)
    if (row.kind === 'group' || row.kind === 'notice' || interim) {
      hasActivity = true
      boundary = work.length
    }
  }
  // Give the work one summary, even when all of it fits in one group.
  // Keep the entire trailing answer visible, including during reporting.
  if (hasActivity && boundary && (boundary < work.length || last.completion)) {
    const details = work.slice(0, boundary)
    const until = details.findLast((row) => row.through != null || row.timestamp != null)
    const endTime = last.through ?? last.timestamp
    const elapsed = first.timestamp != null && endTime != null ? endTime - first.timestamp : 0
    // A single receipt omits work before a steer.
    // With no wall clock, only add receipts if they cover the entire chain.
    const duration = split && elapsed > 0 ? elapsed : (last.completion && measured) || elapsed
    output.push({
      kind: 'process',
      key: -origin.key,
      rows: details,
      duration: duration > 0 ? duration : undefined,
      timestamp: details.find((row) => row.timestamp != null)?.timestamp,
      through: until?.through ?? until?.timestamp,
    })
  } else boundary = 0
  for (let i = boundary; i < work.length; i++) output.push(work[i])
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
    const emit = (end: number, through = end) => {
      if (end === start) return
      this.ranges.push({ end, offset: this.output.length })
      if (through > start) project(rows, start, through, true, this.output)
      if (through < end) project(rows, through, end, false, this.output)
      start = end
    }
    let reported = start
    for (let i = start; i < rows.length; i++) {
      const row = rows[i]
      const reply = reportingReply(row)
      if (reply && !reply.progressOnly) reported = i + 1
      // Automatic compaction belongs to the running turn. Manual /compact
      // must not pull the previous answer into a collapsed process on replay.
      const separate = row.kind === 'notice' && (row.text !== 'compact_boundary' || row.manualCompact)
      // A steer can only join an existing user prompt, never a task receipt.
      if ((row.kind === 'user' && (!row.steer || rows[start].kind !== 'user')) || separate) {
        emit(i, row.kind === 'notice' && row.interrupted ? start : i)
      }
      // Once delivered, a reply remains visible even if another task
      // wakes Claude and its new answer is only an addendum.
      if (separate || (row.completion && !row.completion.more)) emit(i + 1)
    }
    // Keep the last report and its folded work in place when tools resume.
    // Only the suffix is live. One range lets the next report extend the same fold.
    emit(rows.length, busy ? Math.max(start, reported) : rows.length)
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
