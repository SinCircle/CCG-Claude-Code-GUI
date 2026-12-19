type WorkflowMeta = { name: string; description: string; phases: string[] }
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

// Only read the leading declaration. Scripts, including previously saved
// ones, are untrusted. Accept literals, never evaluate JavaScript.
function readMeta(source: string) {
  if (source.length > 524288) return
  let pos = 0
  let count = 0
  const skip = /(?:\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)+/y
  const ident = /[A-Za-z_$][\w$]*/y
  const primitive = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y
  function take(pattern: RegExp) {
    pattern.lastIndex = pos
    const match = pattern.exec(source)
    if (match) pos = pattern.lastIndex
    return match?.[0] || ''
  }
  function token(value: string) {
    take(skip)
    if (!source.startsWith(value, pos)) return false
    pos += value.length
    return true
  }
  function invalid(): never {
    throw new SyntaxError('Invalid workflow metadata')
  }
  function string() {
    const quote = source[pos++]
    if (quote !== '"' && quote !== "'" && quote !== '`') invalid()
    let result = ''
    while (pos < source.length) {
      const c = source[pos++]
      if (c === quote) return result
      if (quote === '`' && c === '$' && source[pos] === '{') invalid()
      if (quote !== '`' && (c === '\n' || c === '\r')) invalid()
      if (c !== '\\') {
        result += c
        continue
      }
      const escaped = source[pos++]
      if (escaped === 'u' || escaped === 'x') {
        const hex = take(escaped === 'x' ? /[\da-f]{2}/iy : /[\da-f]{4}|\{[\da-f]{1,6}\}/iy)
        if (!hex) invalid()
        result += String.fromCodePoint(parseInt(hex.replace(/[{}]/g, ''), 16))
      } else if (escaped === '\r' || escaped === '\n') {
        if (escaped === '\r' && source[pos] === '\n') pos++
      } else {
        if (/\d/.test(escaped)) invalid()
        const codes: Record<string, string> = { b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' }
        result += codes[escaped] ?? escaped
      }
    }
    return invalid()
  }
  function value(depth: number): any {
    if (depth > 16 || ++count > 16384) invalid()
    if (token('{')) {
      const fields = Object.create(null)
      while (!token('}')) {
        const key = take(ident) || string()
        if (Object.hasOwn(fields, key) || !token(':')) invalid()
        fields[key] = value(depth + 1)
        if (token('}')) break
        if (!token(',')) invalid()
      }
      return fields
    }
    if (token('[')) {
      const list = []
      while (!token(']')) {
        list.push(value(depth + 1))
        if (token(']')) break
        if (!token(',')) invalid()
      }
      return list
    }
    const literal = take(primitive)
    return literal ? JSON.parse(literal) : string()
  }
  try {
    for (const word of ['export', 'const', 'meta']) {
      take(skip)
      if (take(ident) !== word) return
    }
    if (!token('=')) return
    take(skip)
    if (source[pos] !== '{') return
    const meta = value(0)
    const gap = take(skip)
    if (
      pos < source.length &&
      source[pos] !== ';' &&
      !(/[\n\r]/.test(gap) && /[a-z_$]/i.test(source[pos]))
    )
      return
    return meta
  } catch {
    return
  }
}

export function workflowMeta(input: any): WorkflowMeta {
  const path = text(input?.scriptPath)
  if (path) {
    const file = path.split(/[\\/]/).at(-1) || path
    return {
      name: file.replace(/\.[cm]?[jt]s$/i, '').replace(/-wf_[a-z0-9-]{6,}$/i, ''),
      description: '',
      phases: [],
    }
  }
  const script = input?.script
  const meta = typeof script === 'string' && script ? readMeta(script) : null
  const phases = Array.isArray(meta?.phases)
    ? meta.phases
        .map((p: any) => text(p) || text(p?.title) || text(p?.name) || text(p?.label))
        .filter(Boolean)
    : []
  return { name: text(meta?.name) || text(input?.name), description: text(meta?.description), phases }
}
