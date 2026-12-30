type Series = { name: string; values: number[]; mark?: 'bar' | 'line' }
export type Chart = {
  type: 'line' | 'bar' | 'pie'
  title: string
  unit: string
  labels: string[]
  series: Series[]
  range?: [number, number]
  axis?: string
}

// Model output is data only. Reject partial, ambiguous and outsize specs instead
// of coercing values or silently dropping rows.
function label(value: unknown, limit = 64): value is string {
  return (
    typeof value === 'string' && !!value.trim() && value.length <= limit && !/[\x00-\x1f]/.test(value)
  )
}

export function parseChart(source: string): Chart | undefined {
  if (source.length > 16384) return
  let spec
  try {
    spec = JSON.parse(source)
  } catch {
    return
  }
  if (
    !spec ||
    typeof spec !== 'object' ||
    Object.keys(spec).some(
      (key) => !['type', 'title', 'unit', 'labels', 'values', 'series'].includes(key),
    )
  )
    return
  const { type, labels, title = '', unit = '', values, series } = spec
  if (type !== 'bar' && type !== 'line' && type !== 'pie') return
  if ((title !== '' && !label(title, 120)) || (unit !== '' && !label(unit, 16))) return
  if (
    !Array.isArray(labels) ||
    labels.length < (type === 'line' ? 2 : 1) ||
    labels.length > (type === 'pie' ? 8 : 256) ||
    !labels.every((s) => label(s))
  )
    return
  const data = (list: unknown): list is number[] =>
    Array.isArray(list) &&
    list.length === labels.length &&
    list.every(
      (n) =>
        typeof n === 'number' &&
        Number.isFinite(n) &&
        Math.abs(n) <= Number.MAX_SAFE_INTEGER &&
        (n === 0 || Math.abs(n) >= 1e-12),
    )
  if (values !== undefined) {
    if (series !== undefined || !data(values)) return
    if (type === 'pie' && (values.some((v) => v < 0) || !values.some((v) => v > 0))) return
    return { type, title, unit, labels, series: [{ name: '', values }] }
  }
  if (
    type === 'pie' ||
    !Array.isArray(series) ||
    !series.length ||
    series.length > 4 ||
    !series.every((s) => label(s?.name, 40) && data(s.values) && Object.keys(s).length === 2) ||
    new Set(series.map((s) => s.name.trim())).size !== series.length
  )
    return
  return { type, title, unit, labels, series }
}

// Use the same readable axes, exact data table and keyboard controls for
// Mermaid's categorical XY and pie charts. Never ignore unknown directives.
export function mermaidChart(source: string, zh: boolean): Chart | undefined {
  if (source.length > 16384) return
  const lines = source
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !/^%%(?!\{)/.test(s))
  const header = lines.shift() || ''
  const pie = /^pie(?:\s+showData)?(?:\s+title\s+(.+))?$/i.exec(header)
  if (!pie && !/^xychart(?:-beta)?$/i.test(header)) return
  let title = pie?.[1] || ''
  const labels: string[] = [],
    values: number[] = [],
    series: Series[] = []
  let range: Chart['range']
  let axis = ''
  for (const line of lines) {
    const heading = /^title\s+(.+)$/i.exec(line)
    if (heading && !title) {
      title = heading[1]
      continue
    }
    if (pie) {
      const part = /^"([^"]+)"\s*:\s*(\d+(?:\.\d+)?)$/.exec(line)
      if (!part) return
      labels.push(part[1])
      values.push(Number(part[2]))
      continue
    }
    const x = /^x-axis\s+\[(.*)\]$/i.exec(line)
    if (x && !labels.length) {
      for (const name of x[1].split(',')) {
        if (!/^(?:"[^"]+"|[^"]+)$/.test(name.trim())) return
        labels.push(name.trim().replace(/^"(.+)"$/, '$1'))
      }
      continue
    }
    const y = /^y-axis(?:\s+"([^"]+)")?(?:\s+(-?\d+(?:\.\d+)?)\s*-->\s*(-?\d+(?:\.\d+)?))?$/i.exec(line)
    if (y && !axis && !range && (y[1] || y[2])) {
      axis = y[1] || ''
      if (axis && !label(axis)) return
      if (y[2]) range = [Number(y[2]), Number(y[3])]
      continue
    }
    const seriesLine = /^(bar|line)\s+(\[[\d., +eE-]+\])$/i.exec(line)
    if (!seriesLine || series.length >= 4) return
    const mark = seriesLine[1].toLowerCase() === 'line' ? 'line' : 'bar'
    const name = mark === 'bar' ? (zh ? '柱' : 'Bar') : zh ? '线' : 'Line'
    try {
      series.push({ mark, name: name + ' ' + (series.length + 1), values: JSON.parse(seriesLine[2]) })
    } catch {
      return
    }
  }
  title = title.replace(/^"(.+)"$/, '$1')
  if (pie) return parseChart(JSON.stringify({ type: 'pie', title, labels, values }))
  if (!series.length || series.some((s) => s.mark === 'line' && s.values.length < 2)) return
  if (!labels.length) labels.push(...series[0].values.map((_, i) => String(i + 1)))
  const spec =
    series.length === 1
      ? { values: series[0].values }
      : { series: series.map(({ name, values }) => ({ name, values })) }
  const chart = parseChart(JSON.stringify({ type: series[0].mark, title, labels, ...spec }))
  if (!chart) return
  if (range) {
    const [min, max] = range
    if (
      min >= max ||
      Math.max(Math.abs(min), Math.abs(max)) > Number.MAX_SAFE_INTEGER ||
      max - min < 1e-12 ||
      series.some((s) => s.values.some((v) => v < min || v > max))
    )
      return
    chart.range = range
  }
  chart.axis = axis
  if (series.length > 1)
    chart.series = series.sort((a, b) => Number(a.mark === 'line') - Number(b.mark === 'line'))
  return chart
}

const lineHeight = 18
const minPitch = lineHeight + 2
const maxAxisHeight = 86

function tickIndices(count: number, step: number, minSpacing: number) {
  const stride = Math.max(1, Math.ceil(minSpacing / step))
  const intervals = Math.max(1, Math.floor((count - 1) / stride))
  return new Set(
    Array.from({ length: intervals + 1 }, (_, i) => Math.round((i * (count - 1)) / intervals)),
  )
}

// Parallel labels share a right-hand anchor at the tick. Their separation
// perpendicular to the text matters, even when their bounding boxes overlap.
function tilt(width: number, step: number, sizes: number[], x: (i: number) => number) {
  const visible = tickIndices(sizes.length, step, minPitch)
  const indices = [...visible]
  const pitch = Math.min(...indices.slice(1).map((i, j) => x(i) - x(indices[j])))
  const longest = Math.max(...indices.map((i) => sizes[i] + 2))
  for (const angle of [30, 45, 60, 90]) {
    const radians = (angle * Math.PI) / 180
    const sin = Math.sin(radians)
    const cos = Math.cos(radians)
    const height = Math.ceil(longest * sin + lineHeight * cos)
    if (pitch * sin + 0.01 < minPitch || height > maxAxisHeight) continue
    // Keep both ends inside the plot without moving bars or their hit areas.
    const half = (lineHeight / 2) * sin
    const min = Math.max(...indices.map((i) => (sizes[i] + 2) * cos + half - x(i)))
    const max = width - x(sizes.length - 1) - half
    if (min > max || min > 7) continue
    const offset = Math.min(max, Math.max(0, min))
    return { angle, height, offset, visible }
  }
}

// Bars occupy a band. Lines only need enough space at the ends for the
// first and last labels. Keep both endpoints when space gets tight.
export function chartColumns(
  width: number,
  left: number,
  labelWidths: number[],
  banded: boolean,
  sparse = false,
) {
  const count = labelWidths.length
  const span = Math.max(1, width - left)
  const edge = Math.max(labelWidths[0], labelWidths[count - 1])
  // On a narrow line chart use the end margins for ticks before sampling.
  const margin = Math.max(10, (span - (count - 1) * minPitch) / 2)
  const inset =
    banded || count === 1
      ? span / count / 2
      : Math.min(span / 6, 38, margin, Math.max(10, Math.ceil(edge / 2) + 1))
  const step = count === 1 ? span : (span - 2 * inset) / (count - 1)
  const x = (i: number) => left + inset + i * step
  // A single long category must not hide its neighbours. Give each label
  // up to two lines, sampling only when even a short excerpt won't fit.
  const preferred = Math.min(sparse ? 120 : 40, Math.max(...labelWidths))
  const visible = tickIndices(count, step, preferred + 10)
  const indices = [...visible]
  const half = (i: number) => labelWidths[i] / 2 + 1
  // Start at the midpoint between adjacent visible ticks. Let the longer
  // label use space the shorter one leaves unused, keeping an 8px gap.
  const limits = new Map<number, { from: number; to: number }>()
  let from = 0
  for (const [i, index] of indices.entries()) {
    const next = indices[i + 1]
    if (next === undefined) {
      limits.set(index, { from, to: width })
      break
    }
    const room = Math.max(0, (x(next) - x(index)) / 2 - 4)
    const boundary = (x(index) + x(next)) / 2 + Math.min(room, half(index)) - Math.min(room, half(next))
    limits.set(index, { from, to: boundary - 4 })
    from = boundary + 4
  }
  const slots = labelWidths.map((size, i) => {
    const center = x(i)
    const start = i === 0 ? left : center - step / 2
    const end = i === count - 1 ? width : center + step / 2
    const { from, to } = limits.get(i) ?? { from: start, to: end }
    const labelWidth = Math.max(1, Math.min(size + 2, to - from))
    const labelLeft = Math.max(from, Math.min(to - labelWidth, center - labelWidth / 2))
    return { start, end, center, labelLeft, labelWidth, visible: visible.has(i) }
  })
  const wrapped = slots.some((slot, i) => slot.visible && slot.labelWidth < labelWidths[i] + 1)
  // A lone long category often reads better wrapped over two short lines.
  const preferWrap =
    Math.max(...labelWidths) > maxAxisHeight &&
    slots.every((s, i) => s.visible && labelWidths[i] <= s.labelWidth * 1.8)
  if (!sparse && count > 1 && !preferWrap && (wrapped || visible.size < count)) {
    const layout = tilt(width, step, labelWidths, x)
    if (layout) {
      for (const [i, slot] of slots.entries()) {
        slot.visible = layout.visible.has(i)
        slot.labelWidth = labelWidths[i] + 2
        slot.labelLeft = slot.center + layout.offset - slot.labelWidth
      }
      return { step, slots, angle: layout.angle, axisHeight: layout.height, wrapped: false }
    }
  }
  return { step, slots, angle: 0, axisHeight: wrapped ? 34 : lineHeight, wrapped }
}

// Try horizontal, tilted and vertical labels within the card first. If that
// would skip or truncate categories, only the plot needs a wider viewport.
export function chartLayout(
  viewport: number,
  left: number,
  sizes: number[],
  banded: boolean,
  full: boolean,
  amountWidth = 0,
) {
  const fit = chartColumns(viewport, left, sizes, banded)
  const crowded = fit.wrapped || fit.slots.some((slot) => !slot.visible)
  const canSwitch = crowded || fit.angle > 0
  if (!full && canSwitch)
    return { ...chartColumns(viewport, left, sizes, banded, true), width: viewport, canSwitch }
  if (!crowded) return { ...fit, width: viewport, canSwitch }
  const longest = Math.max(...sizes)
  // Fit a whole number of columns between the pinned y-axis and the edge.
  // Otherwise a truncated value such as 4.9 can look like .9 after scrolling.
  const minWidth =
    longest + 2 > maxAxisHeight
      ? Math.min(160, Math.ceil(longest / 2) + 14)
      : Math.max(30, Math.min(54, amountWidth + 9))
  const available = viewport - left
  // Bound the exported plot to a 16K canvas even for hundreds of long names.
  const count = Math.max(Math.floor(available / minWidth), Math.ceil((available * sizes.length) / 16000))
  const pitch = Math.max(Math.min(minWidth, 54), count > 0 ? available / count : minWidth)
  const width = Math.max(viewport, left + sizes.length * pitch)
  return { ...chartColumns(width, left, sizes, true), width, canSwitch }
}

export function chartScale({ series, range }: Chart) {
  if (range) {
    const [min, max] = range
    const ticks = Array.from({ length: 5 }, (_, i) =>
      Number((max - ((max - min) * i) / 4).toPrecision(12)),
    )
    return { ticks, y: (value: number) => (max - value) / (max - min) }
  }
  const values = series.flatMap((s) => s.values)
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const target = (high - low || 1) / 4
  const magnitude = 10 ** Math.floor(Math.log10(target))
  const step = [1, 2, 2.5, 5, 10].find((n) => n * magnitude >= target)! * magnitude
  const min = Math.floor(low / step)
  const max = Math.ceil(high / step) || (low ? 0 : 4)
  const ticks = Array.from({ length: max - min + 1 }, (_, i) =>
    Number(((max - i) * step).toPrecision(12)),
  )
  return { ticks, y: (value: number) => (max - value / step) / (max - min) }
}
