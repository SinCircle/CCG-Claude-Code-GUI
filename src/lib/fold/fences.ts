// Some CLI replies put the opening fence directly after a colon. Markdown
// then treats its closing line as a new block and consumes the rest of the
// answer. Only repair a matched pair, and leave real fenced examples intact.
const attached = /[:：][ \t]*(`{3,})(ccg[ \t]+preview|[\w.+#-]*)[ \t]*$/i
const fence = /^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/
const list = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/

// Marked also emits a code token while the closing line is still streaming.
export function closedFence(raw: string) {
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
  const end = raw.trimEnd()
  const close = /^ {0,3}(`+|~+)$/.exec(end.slice(end.lastIndexOf('\n') + 1))?.[1]
  return !!open && end.includes('\n') && !!close?.startsWith(open)
}

export function repairFences(text: string) {
  if (!/[:：][ \t]*```/.test(text)) return text
  const lines = text.split(/\r?\n/)
  let repaired = false
  let active = ''
  let candidate = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const mark = fence.exec(line)
    if (active) {
      if (mark?.[1].startsWith(active) && !mark[2].trim()) active = ''
      continue
    }
    if (!mark) {
      if (/^ {0,3}\S/.test(line) && attached.test(line)) candidate = i
      continue
    }
    const start = candidate
    candidate = -1
    const pair = start >= 0 && attached.exec(lines[start])
    if (!pair || !mark[1].startsWith(pair[1]) || line.trim() !== mark[1] || i <= start + 1) {
      active = mark[1]
      continue
    }

    repaired = true
    const heading = lines[start].slice(0, pair.index + 1)
    const indent = ' '.repeat(list.exec(heading)?.[0].length ?? 0)
    const body = lines.slice(start + 1, i)
    // A single unlabelled value can wrap as an inline literal without
    // turning the surrounding paragraph into a scrolling code panel.
    if (!pair[2] && body.length === 1 && !body[0].includes(pair[1])) {
      lines[start] = heading + '  '
      lines[start + 1] = indent + pair[1] + ' ' + body[0] + ' ' + pair[1] + '  '
      lines[i] = ''
    } else {
      lines[start] = heading + '\n' + indent + pair[1] + pair[2]
      if (indent && !body.every((row) => !row || row.startsWith(indent))) {
        for (let j = start + 1; j < i; j++) lines[j] = indent + lines[j]
      }
      lines[i] = indent + mark[1]
    }
    const next = lines[i + 1]
    if (indent && next && !/^\s/.test(next) && !list.test(next) && !fence.test(next))
      lines[i + 1] = indent + next
  }
  return repaired ? lines.join('\n') : text
}
