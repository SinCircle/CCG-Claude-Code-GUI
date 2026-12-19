export function writeTool(name: string) {
  return /^(Write|Edit|NotebookEdit|MultiEdit)$/.test(name)
}

// Read only a top-level destination from streamed tool arguments. The file
// body may precede the path and can be much larger than the preview buffer.
// Escaped JSON inside source code must never be interpreted as a destination.
const fields = ['file_path', 'notebook_path', 'path'] as const

export function destination(input: unknown) {
  if (!input || typeof input !== 'object') return
  for (const key of fields) {
    const path = (input as Record<string, unknown>)[key]
    if (typeof path === 'string' && path && !/[\\/]$|^[a-z]:$/i.test(path)) return { key, path }
  }
}

// Keep the most recent lines of a large Write even after its initial preview
// fills. Only complete JSON escapes may enter the preview. The final CLI
// message replaces this temporary window with the full file.
class WriteTail {
  private lines: string[] = []
  private line = ''
  private escape = ''
  private dropped = 0

  push(c: string) {
    if (!this.escape && c === '\\') {
      this.escape = c
      return
    }
    if (this.escape) {
      this.escape += c
      if (this.escape[1] === 'u' && this.escape.length < 6) return
      try {
        c = JSON.parse('"' + this.escape + '"')
      } catch {
        c = ''
      }
      this.escape = ''
    }
    if (c === '\n') {
      this.lines.push(this.line.replace(/\r$/, ''))
      this.line = ''
      if (this.lines.length > 256) {
        this.lines.shift()
        this.dropped++
      }
    } else if (this.line.length < 4096) this.line += c
    else if (this.line.length === 4096) this.line += '…'
  }

  snapshot() {
    const lines = this.lines.slice()
    if (this.line) lines.push(this.line)
    return { lines, dropped: this.dropped }
  }
}

export class StreamPath {
  tail?: WriteTail
  constructor(private readonly writing: boolean) {}
  private depth = 0
  private quoted = false
  private escaped = false
  private key = true
  private field = ''
  private token = ''

  push(chunk: string) {
    let found: ReturnType<typeof destination>
    for (const c of chunk) {
      if (!this.quoted) {
        if (c === '"') {
          this.quoted = true
          this.token = ''
        } else if (c === '{' || c === '[') this.depth++
        else if (c === '}' || c === ']') this.depth--
        else if (this.depth === 1 && c === ',') {
          this.key = true
          this.field = ''
        }
        continue
      }
      if (!this.escaped && c === '"') {
        this.quoted = false
        if (this.depth !== 1) continue
        if (this.key) {
          this.key = false
          if (this.writing && this.token === 'content') {
            this.field = 'content'
            this.tail = new WriteTail()
          } else this.field = fields.find((key) => key === this.token) ?? ''
        } else if (this.field && this.field !== 'content' && this.token.length <= 65536) {
          try {
            const path = JSON.parse('"' + this.token + '"')
            const result = destination({ [this.field]: path })
            if (result) found = result
          } catch {
            // Ignore malformed deltas. The canonical tool input can still follow.
          }
        }
        continue
      }
      if (this.field === 'content' && this.depth === 1) this.tail?.push(c)
      else if (
        this.depth === 1 &&
        (this.key || this.field) &&
        this.token.length <= (this.key ? 16 : 65536)
      )
        this.token += c
      this.escaped = !this.escaped && c === '\\'
    }
    return found
  }
}
