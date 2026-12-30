type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }
export type UsageDay = {
  sessions: number[]
  messages: Record<number, number>
  tools: number
  durationMs: number
  models: (Tokens & { model: string })[]
}
export type Usage = { days: UsageDay[]; partial: boolean }
export type Period = 7 | 30 | 90

// Per WebView, shared across settings mounts. A manual refresh always bypasses
// completed results, but joins a scan already running for the same dates.
export function usageReader(scan: (dates: number[]) => Promise<Usage>) {
  let last: { key: string; time: number; request: Promise<Usage> } | undefined
  let displayed: { key: string; result: Usage } | undefined
  function read(dates: number[], force = false) {
    const key = dates.join(',')
    if (
      last?.key === key &&
      (last.time === Infinity || (!force && performance.now() - last.time < 30_000))
    )
      return last.request
    const request = scan(dates)
      .then((result) => {
        if (result.days.length !== 90) throw Error('Invalid usage response')
        if (last?.request === request) {
          last.time = performance.now()
          displayed = { key, result }
        }
        return result
      })
      .catch((error) => {
        if (last?.request === request) last = undefined
        throw error
      })
    last = { key, time: Infinity, request }
    return request
  }
  // Reopening Settings can show the previous chart while a stale read is
  // being refreshed. Never pair an old range with today's date labels.
  read.peek = (dates: number[]) => (displayed?.key === dates.join(',') ? displayed.result : undefined)
  return read
}

// Construct each local midnight separately. Not every day lasts 24 hours.
export function boundaries(today = new Date()) {
  return Array.from({ length: 91 }, (_, i) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - 89 + i).getTime(),
  )
}

const empty = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
function add(total: Tokens, row: Tokens) {
  total.input += row.input
  total.output += row.output
  total.cacheRead += row.cacheRead
  total.cacheWrite += row.cacheWrite
}
function count(tokens: Tokens) {
  return tokens.input + tokens.output + tokens.cacheWrite + tokens.cacheRead
}

export function summarize(days: UsageDay[], dates: number[], period: Period) {
  const models = new Map<string, Tokens>()
  const sessions = new Set<number>()
  const hours = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
  const tokens = empty()
  let messages = 0
  let tools = 0
  let durationMs = 0
  const start = days.length - period
  const trend = days.slice(start).map((day, i) => {
    for (const id of day.sessions) sessions.add(id)
    let sent = 0
    for (const [timestamp, count] of Object.entries(day.messages)) {
      const date = new Date(Number(timestamp))
      hours[(date.getDay() + 6) % 7][date.getHours()] += count
      sent += count
    }
    messages += sent
    tools += day.tools
    durationMs += day.durationMs
    let total = 0
    for (const row of day.models) {
      const sum = models.get(row.model) ?? empty()
      add(sum, row)
      models.set(row.model, sum)
      add(tokens, row)
      total += count(row)
    }
    return {
      date: dates[start + i],
      sessions: day.sessions.length,
      messages: sent,
      tools: day.tools,
      durationMs: day.durationMs,
      tokens: total,
    }
  })
  return {
    trend,
    hours,
    totals: { sessions: sessions.size, messages, tools, tokens: count(tokens), durationMs },
    active: trend.filter((d) => d.sessions || d.messages || d.tools || d.tokens || d.durationMs).length,
    tokens,
    models: Array.from(models, ([model, value]) => ({ model, ...value, total: count(value) }))
      .filter((row) => row.total > 0)
      .sort((a, b) => b.total - a.total || a.model.localeCompare(b.model)),
  }
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 })
export function shortNumber(n: number) {
  return n < 10000 ? n.toLocaleString('en-US') : compact.format(n)
}

export function axisLimit(max: number) {
  if (max <= 2) return 2
  const step = Math.max(2, 10 ** Math.floor(Math.log10(max / 2)))
  return Math.ceil(max / step) * step
}

const second = 1000
const minute = 60 * second
const hour = 60 * minute

export function durationLimit(ms: number) {
  const unit = ms > 90 * minute ? hour : ms > 90 * second ? minute : second
  return axisLimit(ms / unit) * unit
}

export function usageDuration(ms: number, precise = false) {
  if (ms <= 0) return '0s'
  if (ms < second) return '<1s'
  if (!precise) {
    const [unit, suffix] = ms >= hour ? [hour, 'h'] : ms >= minute ? [minute, 'm'] : [second, 's']
    return compact.format(ms / unit) + suffix
  }
  const seconds = Math.floor(ms / second)
  return [Math.floor(seconds / 3600) + 'h', (Math.floor(seconds / 60) % 60) + 'm', (seconds % 60) + 's']
    .filter((s) => !s.startsWith('0'))
    .join(' ')
}
