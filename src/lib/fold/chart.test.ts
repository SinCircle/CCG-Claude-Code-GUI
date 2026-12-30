import { describe, expect, it } from 'vitest'
import { chartColumns, chartLayout, chartScale, mermaidChart, parseChart } from './chart'
import { diagramTitle } from './diagram'
import { createParser } from './markdown'
import zh from '../settings/instructions.zh.md?raw'
import en from '../settings/instructions.en.md?raw'

const basic = { type: 'bar', labels: ['甲', '乙'], values: [1, 2] }
const parse = (overrides: object) => parseChart(JSON.stringify({ ...basic, ...overrides }))

describe('preview fences', () => {
  const parser = createParser(false)
  const render = (s: string) => parser.parse(s, { async: false })
  const body = JSON.stringify(basic)
  it('keeps the whole language name, and only activates a matching closing fence', () => {
    for (const name of ['CCG preview', 'ccg   Preview', 'ccg-preview', 'mermaid']) {
      for (const mark of ['```', '~~~~']) {
        const block = mark + name + '\n' + body + '\n' + mark
        for (let i = 0; i < block.length; i++)
          expect(render(block.slice(0, i))).not.toContain('preview-host')
        const html = render(block + '\n\nAfter')
        expect(html).toContain('preview-host')
        expect(html).toContain(name === 'mermaid' ? '<span>mermaid</span>' : '<span>CCG preview</span>')
        expect(html).toContain('<p>After</p>')
        expect(render(block + 'stray')).not.toContain('preview-host')
      }
    }
    expect(render('图：```CCG preview\n' + body + '\n```')).toContain('preview-host')
    expect(render('````md\n```CCG preview\n' + body + '\n```\n````')).not.toContain('preview-host')
    for (const name of ['CCG', 'json', 'preview', 'CCG preview js', 'mermaid config'])
      expect(render('```' + name + '\n' + body + '\n```')).not.toContain('preview-host')
  })
  it('keeps both shipped examples usable', () => {
    for (const prompt of [zh, en]) {
      const sample = prompt.match(/`(\{"type":"bar".*?\})`/)?.[1]
      expect(parseChart(sample || '')?.series[0].values).toEqual([8, 5])
    }
  })
})

describe('chart alignment', () => {
  it('keeps every label in full mode and only widens a crowded plot', () => {
    for (const banded of [true, false])
      for (const viewport of [74, 154, 266, 494, 676, 1024])
        for (const n of [2, 7, 29, 49, 256])
          for (const length of [31, 84, 85, 150, 430]) {
            const sizes = Array.from({ length: n }, (_, i) => (i % 2 ? 22 : length))
            const layout = chartLayout(viewport, 28, sizes, banded, true, 21)
            expect(layout.width).toBeGreaterThanOrEqual(viewport)
            expect(layout.slots.every((s) => s.visible)).toBe(true)
            expect(layout.wrapped || layout.slots.every((s, i) => s.labelWidth >= sizes[i])).toBe(true)
            if (layout.width > viewport) expect(layout.canSwitch).toBe(true)
          }
    const wide = chartLayout(1024, 28, Array(29).fill(31), true, true)
    expect(wide.width).toBe(1024)
    const short = chartLayout(490, 28, [18, 18, 18], false, true)
    expect(short.canSwitch).toBe(false)
  })
  it('allows the reader to thin out dates without skipping data or either end', () => {
    for (const banded of [true, false]) {
      const sizes = Array(49).fill(62)
      const full = chartLayout(490, 28, sizes, banded, true)
      const sparse = chartLayout(490, 28, sizes, banded, false)
      expect(full.width).toBeGreaterThan(490)
      expect(sparse.width).toBe(490)
      expect(sparse.slots).toHaveLength(49)
      expect(sparse.slots[0].visible && sparse.slots.at(-1)?.visible).toBe(true)
      expect(sparse.slots.some((s) => !s.visible)).toBe(true)
      expect(sparse.angle).toBe(0)
      expect(sparse.canSwitch).toBe(true)
    }
  })
  it('tilts the entire date axis only as far as needed before skipping any dates', () => {
    const sizes = [54, 54, 54, 54, 54, 54, 31]
    for (const [width, expected] of [
      [678, 0],
      [373, 30],
      [266, 45],
      [200, 60],
      [169, 90],
    ]) {
      const { angle, slots, axisHeight } = chartColumns(width, 22, sizes, true)
      expect(angle).toBe(expected)
      expect(axisHeight).toBeLessThanOrEqual(60)
      expect(slots.every((s, i) => s.visible && s.labelWidth >= sizes[i])).toBe(true)
    }
  })
  it('keeps tilted labels separated and inside both edges without changing hit areas', () => {
    for (const banded of [true, false])
      for (const width of [157, 201, 260, 383, 507, 708])
        for (const count of [5, 7, 8, 15, 24, 48]) {
          const sizes = Array.from({ length: count }, (_, i) => (i % 2 ? 30 : 70))
          const { slots, angle, axisHeight } = chartColumns(width, 24, sizes, banded)
          if (!angle) continue
          const sin = Math.sin((angle * Math.PI) / 180)
          const cos = Math.cos((angle * Math.PI) / 180)
          expect(slots[0].visible && slots.at(-1)?.visible).toBe(true)
          let previous = -Infinity
          for (const [i, slot] of slots.entries()) {
            expect(slot.start).toBeCloseTo(i ? slots[i - 1].end : 24)
            if (!slot.visible) continue
            const end = slot.labelLeft + slot.labelWidth
            expect(end - slot.labelWidth * cos - 9 * sin).toBeGreaterThanOrEqual(-0.01)
            expect(end + 9 * sin).toBeLessThanOrEqual(width + 0.01)
            expect(slot.labelWidth * sin + 18 * cos).toBeLessThanOrEqual(axisHeight)
            expect((end - previous) * sin).toBeGreaterThanOrEqual(19.99)
            previous = end
          }
        }
  })
  it('keeps every category when long names have room next to short labels', () => {
    const sizes = [48, 108, 48, 123, 24, 48, 48, 48]
    const { slots } = chartColumns(926, 16, sizes, true)
    for (const [i, slot] of slots.entries()) {
      expect(slot.visible).toBe(true)
      expect(slot.labelWidth).toBeGreaterThanOrEqual(sizes[i])
    }
  })
  it('aligns evenly spaced labels, points and hit areas in a weekly chart', () => {
    const { slots, step } = chartColumns(676, 24, Array(8).fill(32), false)
    expect(slots[0].center - 24).toBe(17)
    expect(676 - slots[7].center).toBe(17)
    for (const [i, slot] of slots.entries()) {
      expect(slot.visible).toBe(true)
      expect(slot.center).toBeCloseTo(slot.labelLeft + slot.labelWidth / 2, 1)
      if (i) expect(slot.center - slots[i - 1].center).toBeCloseTo(step)
    }
  })
  it('keeps endpoints and non-overlapping labels for sparse and dense plots', () => {
    for (const banded of [true, false])
      for (const width of [180, 266, 490, 850])
        for (const count of [1, 2, 5, 8, 12, 31, 48]) {
          const { slots } = chartColumns(
            width,
            32,
            Array.from({ length: count }, (_, i) => (i % 2 ? 40 : 220)),
            banded,
          )
          expect(slots[0].visible && slots.at(-1)?.visible).toBe(true)
          let previous = 32
          let right = -8
          for (const s of slots) {
            expect(s.start).toBeCloseTo(previous)
            expect(s.center).toBeGreaterThan(s.start)
            expect(s.center).toBeLessThan(s.end)
            previous = s.end
            if (!s.visible) continue
            expect(s.labelLeft - right).toBeGreaterThan(7.9)
            right = s.labelLeft + s.labelWidth
            expect(right).toBeLessThanOrEqual(width + 0.01)
          }
          expect(previous).toBe(width)
        }
  })
})

describe('local chart data', () => {
  it('renders larger rankings and date series through both chart formats', () => {
    for (const n of [49, 256]) {
      const labels = Array.from({ length: n }, (_, i) => String(i + 1))
      const values = labels.map(Number)
      expect(parse({ labels, values })?.labels).toEqual(labels)
      expect(parse({ type: 'line', labels, values })?.labels).toEqual(labels)
      expect(mermaidChart('xychart\nbar [' + values.join(',') + ']', true)?.labels).toEqual(labels)
    }
  })
  it('accepts signed decimals and groups with aligned categories', () => {
    const series = [
      { name: 'A', values: [-0.12, 0.01] },
      { name: 'B', values: [0, 0.37] },
    ]
    const chart = parse({ type: 'line', values: undefined, series })!
    expect(chart.series).toEqual(series)
    const scale = chartScale(chart)
    expect(scale.ticks).toContain(0)
    for (const v of series.flatMap((s) => s.values)) {
      expect(scale.y(v)).toBeGreaterThanOrEqual(0)
      expect(scale.y(v)).toBeLessThanOrEqual(1)
    }
    expect(scale.y(-0.12)).toBeGreaterThan(scale.y(0.37))
    expect(chartScale(parse({ values: [0, 0] })!).y(0)).toBe(1)
    expect(chartScale(parse({ values: [-1, -5] })!).y(0)).toBe(0)
    expect(parse({ type: 'pie', values: [0, 10] })).toBeDefined()
  })
  it('rejects untrusted settings, incomplete data, coercions and excessive sizes', () => {
    for (const data of [
      { title: null },
      { unit: 5 },
      { href: 'https://invalid.example' },
      { type: 'html' },
      { values: [1, '2'] },
      { values: [true, null] },
      { values: [1] },
      { values: ['', 3] },
      { type: 'line', labels: ['one'], values: [4] },
      { values: [1e300, 1] },
      { values: [0, 1e-300] },
      { labels: [1, 2] },
      { labels: ['', 'A'] },
      { type: 'pie', values: [-1, 2] },
      { type: 'pie', values: [0, 0] },
      { labels: Array(257).fill('x'), values: Array(257).fill(1) },
      { type: 'pie', labels: Array(9).fill('x'), values: Array(9).fill(1) },
      { series: [{ name: 'x', values: [3, 4] }] },
      { values: undefined, series: Array(2).fill({ name: 'x', values: [3, 4] }) },
      {
        values: undefined,
        series: [
          { name: 'A', values: [1, 2] },
          { name: 'B', values: [1] },
        ],
      },
    ])
      expect(parse(data), JSON.stringify(data)).toBeUndefined()
    expect(parseChart(' '.repeat(16385) + JSON.stringify(basic))).toBeUndefined()
    expect(parseChart('{"values":[1,')).toBeUndefined()
  })
  it('honors explicit bounds and the category order for supported Mermaid series', () => {
    const spec =
      'xychart-beta\ntitle "Visits"\nx-axis ["Apr",Jan]\ny-axis "Count" -10 --> 30\nline [20, 0]\nbar [3, 4]'
    const chart = mermaidChart(spec, false)!
    expect(chart).toMatchObject({
      title: 'Visits',
      axis: 'Count',
      labels: ['Apr', 'Jan'],
      range: [-10, 30],
    })
    expect(chartScale(chart).ticks).toEqual([30, 20, 10, 0, -10])
    expect(chart.series.map((s) => s.mark)).toEqual(['bar', 'line'])
    expect(mermaidChart(spec.replace('30', '10'), false)).toBeUndefined()
    expect(mermaidChart(spec.replace('Apr', 'Apr,May'), false)).toBeUndefined()
    expect(mermaidChart('pie showData title 任务\n"甲" : 1\n"乙" : 2', true)?.series[0].values).toEqual([
      1, 2,
    ])
    for (const spec of [
      'xychart\nbar [1,2]\nscript foo',
      'pie\n"a": -2',
      'xychart\nbar [1,]',
      'xychart horizontal\nline [1,2]',
    ])
      expect(mermaidChart(spec, true)).toBeUndefined()
  })
  it('reserves layout work for recognized diagram types and bounded input', () => {
    for (const source of [
      'flowchart LR\nA --> B',
      'mindmap\n root\n  叶',
      'sequenceDiagram\n A->>B: Hello',
    ])
      expect(diagramTitle(source, false)).toBeTruthy()
    for (const source of [
      'javascript\nalert(1)',
      'flowchart LR\nclick A "https://invalid.example"',
      'mindmap\n' + 'x'.repeat(513),
      'graph TD\n' + 'A --> B\n'.repeat(121),
      'graph TD\n%%{init: {}}%%\nx',
    ])
      expect(diagramTitle(source, true)).toBeUndefined()
  })
})
