import { diffLines } from 'diff'
import { normalize } from '../claude'
import { relativePath } from './detail'
import { outputText, type Action, type Lang } from './feed'
import type { ProcessRow } from './turns'
export type ReviewFile = {
  path: string
  calls: string[]
  before: string | null
  after: string | null
  created: boolean
  status: string
  token?: string | null
}
export type ReviewLine = { kind: '+' | '-' | ' '; number: number; text: string }
export type ReviewSelection = ReturnType<typeof turnEvidence> & { key: number }

export type ReviewGap = {
  kind: 'gap'
  number: number
  text: string
  count: number
  edge: 'start' | 'middle' | 'end'
}
export type ReviewRow = ReviewLine | ReviewGap

const contextLines = 3
export const reviewPageSize = 1200
export type ReviewDiff = NonNullable<ReturnType<typeof reviewDiff>>

export function reviewDiff(file: ReviewFile) {
  if (file.after == null || (!file.created && file.before == null)) return
  const old = file.before ?? ''
  if (old.length + file.after.length > 2_000_000) return
  const parts = diffLines(old, file.after, { timeout: 45, maxEditLength: 3000 })
  if (!parts) return
  let prev = 1,
    next = 1,
    added = 0,
    removed = 0
  const lines: ReviewRow[] = []
  const changes: { row: number; target: number | undefined }[] = []
  for (const part of parts) {
    if (part.added) added += part.count
    if (part.removed) removed += part.count
    const kind = part.added ? '+' : part.removed ? '-' : ' '
    // One stop per contiguous change, regardless of how many tool calls
    // produced it. Use the current revision's offset even for a deletion.
    const prior = lines.at(-1)
    if (kind !== ' ' && (!prior || prior.kind === ' ' || prior.kind === 'gap')) {
      changes.push({ row: lines.length, target: next })
    }
    const first = part === parts[0]
    const last = part === parts.at(-1)
    if (kind === ' ' && first && last) continue
    const from = first ? 0 : contextLines
    const to = last ? part.count : part.count - contextLines
    const texts = part.value.split('\n')
    for (let i = 0; i < part.count;) {
      // Keep a little context around each edit. Revealing the middle of
      // a file must not move subsequent old/new line numbers.
      if (kind === ' ' && i === from && to - from > 1) {
        const count = to - from
        lines.push({
          kind: 'gap',
          number: next,
          count,
          text: texts.slice(from, to).join('\n'),
          edge: first ? 'start' : last ? 'end' : 'middle',
        })
        prev += count
        next += count
        i = to
      } else {
        const number = part.removed ? prev : next
        if (!part.added) prev++
        if (!part.removed) next++
        lines.push({ number, kind, text: texts[i++].replace(/\r$/, '') })
      }
    }
  }
  const last = changes.at(-1)
  if (last && last.target === next) last.target = next > 1 ? next - 1 : undefined
  return { added, removed, lines, changes, limited: lines.length > reviewPageSize }
}

// Keep overlapping context together. Only an actual fold separates two
// horizontal viewports, so adjacent edits never duplicate the same lines.
export function reviewBlocks(lines: ReviewRow[], limit: number) {
  const blocks: { rows: ReviewLine[]; gap?: ReviewGap }[] = []
  let rows: ReviewLine[] = []
  for (const line of lines.slice(0, limit)) {
    if (line.kind === 'gap') {
      blocks.push({ rows, gap: line })
      rows = []
    } else {
      rows.push(line)
    }
  }
  if (rows.length || lines.length > limit) blocks.push({ rows })
  return blocks
}

// Reveal the lines nearest the edits first, on both sides of a middle gap.
export function reviewContext(gap: ReviewGap, shown = 0) {
  const size = Math.min(shown, gap.count)
  const head = gap.edge === 'start' ? 0 : gap.edge === 'end' ? size : Math.ceil(size / 2)
  const tail = gap.count - (size - head)
  const texts = size ? gap.text.split('\n') : []
  const line = (text: string, i: number): ReviewLine => ({
    kind: ' ',
    number: gap.number + i,
    text: text.replace(/\r$/, ''),
  })
  return {
    above: texts.slice(0, head).map(line),
    below: texts.slice(tail).map((text, i) => line(text, i + tail)),
    remaining: gap.count - size,
  }
}

export function testEvidence(action: Action, lang: Lang) {
  if (!action.done || !['Bash', 'PowerShell', 'Shell'].includes(action.name)) return
  const cmd = (action.input as any)?.command
  if (
    typeof cmd !== 'string' ||
    !/(?:^|&&|\|\||;|\n)\s*(?:(?:npm(?:\.cmd)?|pnpm|yarn|bun)(?: run)? (?:test|vitest)|(?:npx |bunx )?(?:vitest|jest|playwright test)|(?:cargo|go|dotnet) test|(?:python(?:3|\.exe)? -m )?(?:pytest|unittest)|node(?:\.exe)? --test)(?:[\s:]|$)/i.test(
      cmd,
    )
  )
    return
  const text = outputText(action.output, lang)
    .replace(/\u001b\[[\d;]*m/g, '')
    .trim()
  const counts = text.match(
    /(?:^|\n)\s*(?:Tests?\s+|test result: (?:ok|FAILED)\.\s+|=+\s*)?(\d+) passed\b(?:\s*\(\d+\))?/im,
  )
  const failed = !!action.error || /\b[1-9]\d* failed\b/i.test(text)
  return { cmd, text, failed, passed: !failed && counts ? Number(counts[1]) : 0 }
}

export function turnEvidence(row: ProcessRow, lang: Lang, cwd = '') {
  const writes = new Map<string, Action[]>()
  const tests = []
  for (const part of row.rows) {
    if (part.kind !== 'group') continue
    for (const action of part.actions) {
      if (action.role !== 'tool' || action.depth || !action.done) continue
      const test = testEvidence(action, lang)
      if (test) tests.push(test)
      if (action.error || !['Write', 'Edit', 'NotebookEdit', 'MultiEdit'].includes(action.name)) continue
      const input = action.input as any
      const file = input?.file_path || input?.notebook_path
      if (typeof file !== 'string') continue
      const key = normalize(relativePath(file, cwd)).replace(/^(?:\.\/)+/, '')
      const group = writes.get(key) ?? []
      group.push(action)
      writes.set(key, group)
    }
  }
  const fallback: ReviewFile[] = [...writes.values()].map((actions) => {
    const input = actions[0].input as any
    return {
      path: input.file_path || input.notebook_path,
      calls: actions.map((a) => a.toolUseId ?? ''),
      before: null,
      after: null,
      created: false,
      status: 'unknown',
    }
  })
  return { fallback, calls: fallback.flatMap((f) => f.calls), tests }
}
