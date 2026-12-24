import type { Lang } from './feed'
import type { TimelineRow } from './turns'

const interval = 30 * 60 * 1000
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// A missing timestamp stays unknown. In particular, do not use a log's
// modification time or the time when an older session was opened.
export function eventTime(value: unknown): number | undefined {
  if (typeof value !== 'string') return
  const fields =
    /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(value)
  if (!fields) return
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return
  // Date.parse silently rolls e.g. February 30 into March.
  if (+fields[3] > 28 && +fields[3] > new Date(Date.UTC(+fields[1], +fields[2], 0)).getUTCDate()) return
  return ms
}

function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  )
}

export type TimeMarkerMode = 'off' | 'auto' | 'turn'

export function timeDividers(rows: readonly TimelineRow[], start = 0, mode: TimeMarkerMode = 'auto') {
  const marks = new Map<number, number>()
  if (mode === 'off') return marks
  // Auto marks the opening prompt and new prompts after a pause. Include the
  // prior turn so loading older messages never changes that decision.
  let i = Math.min(start, rows.length)
  while (mode === 'auto' && i > 0) {
    const row = rows[--i]
    if (row.kind === 'user' && !row.steer) break
  }
  let opening = i === 0
  let end: number | undefined
  for (; i < rows.length; i++) {
    const row = rows[i]
    // A stop ends the turn even when there is no final answer. A local
    // interruption without a timestamp gives no reliable idle interval.
    if (row.kind === 'notice') {
      if (row.interrupted) end = row.through
      continue
    }
    if (row.kind === 'user' && !row.steer) {
      if (
        i >= start &&
        row.timestamp != null &&
        (mode === 'turn' || opening || (end != null && row.timestamp - end >= interval))
      ) {
        marks.set(row.key, row.timestamp)
      }
      opening = false
    }
    // Folded work can appear after a later steer. Never move the clock back.
    const at = row.through ?? row.timestamp
    if (at != null && (end == null || at > end)) end = at
  }
  return marks
}

export function timeLabel(ms: number, lang: Lang, now: Date) {
  const date = new Date(ms)
  // Yesterday is a calendar day, not always 24 hours ago.
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const zh = lang === 'zh'
  const otherYear = date.getFullYear() !== now.getFullYear()
  let day: string
  if (sameDay(date, now)) day = zh ? '今天' : 'Today'
  else if (sameDay(date, yesterday)) day = zh ? '昨天' : 'Yesterday'
  else if (zh)
    day =
      (otherYear ? date.getFullYear() + '年' : '') + (date.getMonth() + 1) + '月' + date.getDate() + '日'
  else
    day = months[date.getMonth()] + ' ' + date.getDate() + (otherYear ? ', ' + date.getFullYear() : '')
  const hours = date.getHours()
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const clock = zh
    ? String(hours).padStart(2, '0') + ':' + minutes
    : (hours % 12 || 12) + ':' + minutes + (hours < 12 ? ' AM' : ' PM')
  return { day, clock, iso: date.toISOString() }
}
