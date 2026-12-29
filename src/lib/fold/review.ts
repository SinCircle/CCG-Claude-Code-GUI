import { diffLines } from 'diff'
import { normalize } from '../claude'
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
  const lines: (ReviewLine | null)[] = []
  for (const part of parts) {
    const texts = part.value.split('\n')
    if (texts.at(-1) === '') texts.pop()
    if (part.added) added += texts.length
    if (part.removed) removed += texts.length
    const kind = part.added ? '+' : part.removed ? '-' : ' '
    for (let i = 0; i < texts.length; i++) {
      const number = part.removed ? prev : next
      if (!part.added) prev++
      if (!part.removed) next++
      if (
        kind === ' ' &&
        (part === parts[0] || i >= 2) &&
        (part === parts.at(-1) || i < texts.length - 2)
      ) {
        if (lines.length && lines.at(-1) !== null && part !== parts.at(-1)) lines.push(null)
        continue
      }
      if (lines.length < 1201) lines.push({ number, kind, text: texts[i].replace(/\r$/, '') })
    }
  }
  return { added, removed, lines: lines.slice(0, 1200), limited: lines.length > 1200 }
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

export function turnEvidence(row: ProcessRow, lang: Lang) {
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
      const key = normalize(file)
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
