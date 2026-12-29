import { SvelteMap } from 'svelte/reactivity'
import { normalize, search, type Session } from './claude'
import { isSavedSession } from './historyPreferences'
import { outputText, type Lang } from './fold/feed'
import type { TimelineRow } from './fold/turns'

type Details = { title?: string; tags: string[] }
const key = 'cf:chatDetails'
export const chatDetails = new SvelteMap<string, Details>()
export function tagsFrom(text: string) {
  const unique = new Map<string, string>()
  for (const part of text.split(/[,，;；\n]/)) {
    const tag = part.trim().replace(/^#+/, '').trim().slice(0, 36)
    if (tag && !unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag)
  }
  return [...unique.values()].slice(0, 16)
}
try {
  const records = JSON.parse(localStorage.getItem(key) || '{}')
  for (const [id, v] of Object.entries<any>(records)) {
    if (isSavedSession(id) && Array.isArray(v?.tags))
      chatDetails.set(id, {
        title: typeof v.title === 'string' ? v.title : undefined,
        tags: tagsFrom(v.tags.join(',')),
      })
  }
} catch {
  /* A missing or damaged preference must not block history. */
}

export function setDetails(id: string, details?: Details) {
  if (!isSavedSession(id)) return
  const next = new Map(chatDetails)
  if (details && (details.title || details.tags.length)) next.set(id, details)
  else next.delete(id)
  localStorage.setItem(key, JSON.stringify(Object.fromEntries(next)))
  if (next.has(id)) chatDetails.set(id, next.get(id)!)
  else chatDetails.delete(id)
}
export function labelSession(s: Session): Session {
  const title = chatDetails.get(s.id)?.title
  return title ? { ...s, title, named: true } : s
}
export type ChatFilter = { project: string; since: string; until: string; tag: string }
export function matchesFilters(s: Session, filter: ChatFilter) {
  if (filter.project && normalize(s.cwd) !== normalize(filter.project)) return false
  if (filter.tag && !chatDetails.get(s.id)?.tags.includes(filter.tag)) return false
  if (filter.since && s.updated < new Date(filter.since + 'T00:00:00').getTime()) return false
  if (filter.until && s.updated > new Date(filter.until + 'T23:59:59.999').getTime()) return false
  return true
}
export function matchingMetadata(sessions: Session[], term: string) {
  const ids = new Set(search(sessions, term).map((s) => s.id))
  for (const s of sessions)
    if (
      chatDetails
        .get(s.id)
        ?.tags.some((t) => t.toLowerCase().includes(term.toLowerCase().replace(/^#/, '')))
    )
      ids.add(s.id)
  return ids
}

export type TextHit = { snippet: string; tool?: string }
export type RowHit = TextHit & { row: number; outer?: number; key: number }
export type FindRequest = { term: string; index: number; target?: TextHit; includeProcess?: boolean }
export function excerpt(s: string, term: string) {
  const at = s.toLowerCase().indexOf(term.toLowerCase())
  if (at < 0) return ''
  const start = Math.max(0, at - 18),
    end = at + term.length + 44
  return (start ? '…' : '') + s.slice(start, end).replace(/\s+/g, ' ') + (end < s.length ? '…' : '')
}
export function findInRows(
  rows: TimelineRow[],
  term: string,
  lang: Lang,
  includeProcess = false,
  busy = false,
) {
  const hits: RowHit[] = []
  if (!term.trim()) return hits
  // Undated replays cannot always fold the work. A subsequent tool still
  // makes the preceding prose progress, even when no disclosure was drawn.
  let confirmed = 0
  rows.forEach((outer, row) => {
    if (!includeProcess) {
      if (outer.kind === 'process' || outer.kind === 'group') {
        hits.length = confirmed
        return
      }
      if (outer.kind === 'notice' || outer.error || outer.pending) return
    }
    for (const item of outer.kind === 'process' ? outer.rows : [outer]) {
      const target = { row, outer: outer.kind === 'process' ? outer.key : undefined, key: item.key }
      if (item.kind === 'group') {
        for (const action of item.actions) {
          if (action.role !== 'tool') continue
          const input = action.input as any
          const text = [
            input?.file_path,
            input?.path,
            input?.notebook_path,
            input?.command,
            action.summary,
            action.error ? outputText(action.output, lang) : '',
          ]
            .filter((v) => typeof v === 'string')
            .join('\n')
          const snippet = excerpt(text, term)
          if (snippet) hits.push({ ...target, snippet, tool: action.toolUseId })
        }
      } else {
        const snippet = excerpt(item.text, term)
        if (snippet) hits.push({ ...target, snippet })
      }
    }
    if (outer.kind === 'user' || (outer.kind === 'assistant' && outer.completion))
      confirmed = hits.length
  })
  if (busy && !includeProcess) hits.length = confirmed
  return hits
}

// Messages loaded from disk may have been folded or joined differently
// since the preview was produced. Prefer the actual tool or matching text.
export function hitIndex(results: RowHit[], request?: FindRequest) {
  if (!request || !results.length) return 0
  const { target, index } = request
  if (target) {
    const matches = (hit: RowHit) =>
      target.tool ? hit.tool === target.tool : !hit.tool && hit.snippet === target.snippet
    if (!results[index] || !matches(results[index])) {
      const i = results.findIndex(matches)
      if (i >= 0) return i
    }
  }
  return index % results.length
}

export function chatMarkdown(s: Session, rows: TimelineRow[], lang: Lang) {
  const tags = chatDetails.get(s.id)?.tags ?? []
  const result = [
    '# ' + s.title.replace(/[\r\n]+/g, ' '),
    ...(tags.length ? [tags.map((t) => '#' + t).join(' ')] : []),
  ]
  const labels =
    lang === 'zh'
      ? { user: '我', assistant: 'Claude', notice: '提示' }
      : { user: 'You', assistant: 'Claude', notice: 'Notice' }
  for (const outer of rows) {
    for (const row of outer.kind === 'process' ? outer.rows : [outer]) {
      if (row.kind === 'group') continue
      const text =
        row.text === 'compact_boundary'
          ? lang === 'zh'
            ? '上下文已压缩'
            : 'Context compacted'
          : row.text
      const images =
        row.images?.map((_, i) => '[' + (row.imageNames?.[i] || 'Image ' + (i + 1)) + ']') ?? []
      if (text || images.length) result.push('## ' + labels[row.kind], ...images, text)
    }
  }
  return result.join('\n\n').trimEnd() + '\n'
}
