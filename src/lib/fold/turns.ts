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

export function processLabel(ms: number | undefined, lang: Lang) {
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

function visible(row: Row) {
  return row.kind !== 'group' || row.actions.some((a) => a.role !== 'thought' || !a.done || a.duration)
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
  if (!complete || first.kind !== 'user') {
    for (let i = start; i < end; i++) {
      const row = rows[i]
      if (!visible(row)) continue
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
  let afterSteer = false
  for (let i = start; i < end; i++) {
    const row = rows[i]
    if (row.completion?.more) {
      split = true
      hasActivity = true
    }
    if (row.kind === 'user') {
      output.push(row)
      afterSteer = !!row.steer
      continue
    }
    if (afterSteer) {
      // A final receipt can cross a last-moment steer. Keep the existing
      // reply available until another assistant block actually follows it.
      if (work.length) hasActivity = true
      boundary = work.length
      afterSteer = false
    }
    if (visible(row)) work.push(row)
    if (row.kind === 'group' || row.kind === 'notice' || row.completion?.more) {
      hasActivity = true
      boundary = work.length
    }
  }
  // A finished turn always gets the same elapsed-time summary, even when
  // all work fits in one group. Keep the entire trailing answer visible.
  if (hasActivity && boundary && (boundary < work.length || last.completion)) {
    const details = work.slice(0, boundary)
    const until = details.findLast((row) => row.through != null || row.timestamp != null)
    const endTime = last.through ?? last.timestamp
    const elapsed = first.timestamp != null && endTime != null ? endTime - first.timestamp : 0
    // A final receipt may cover only the last of several steered requests.
    const measured = split ? undefined : last.completion?.duration
    output.push({
      kind: 'process',
      // The originating prompt key cannot collide with a tool's live key.
      key: -first.key,
      rows: details,
      duration: measured && measured > 0 ? measured : elapsed > 0 ? elapsed : undefined,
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
    if (embedded) return rows.filter(visible)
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
    const emit = (end: number, complete: boolean) => {
      if (end === start) return
      this.ranges.push({ end, offset: this.output.length })
      project(rows, start, end, complete, this.output)
      start = end
    }
    for (let i = start; i < rows.length; i++) {
      const row = rows[i]
      // Automatic compaction belongs to the running turn. Manual /compact
      // must not pull the previous answer into a collapsed process on replay.
      const separate = row.kind === 'notice' && (row.text !== 'compact_boundary' || row.manualCompact)
      if ((row.kind === 'user' && !row.steer) || row.backgroundTurn || separate) {
        emit(i, !(row.kind === 'notice' && row.interrupted))
      }
      if ((row.completion && !row.completion.more) || separate) emit(i + 1, true)
    }
    emit(rows.length, !busy)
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
