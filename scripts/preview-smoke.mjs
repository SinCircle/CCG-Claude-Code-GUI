// node scripts/preview-smoke.mjs. Headless Edge, synthetic data, no CLI or external resources.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const line = {
  type: 'line',
  title: '每周构建耗时',
  unit: '秒',
  labels: Array.from({ length: 8 }, (_, i) => '第' + (i + 1) + '周'),
  series: [
    { name: '全量构建', values: [68, 55, 59, 49, 54, 46, 41, 32] },
    { name: '增量构建', values: [43, 32, 40, 21, 24, 32, 24, 20] },
  ],
}
const bar = {
  type: 'bar',
  title: '各环节耗时',
  unit: '秒',
  labels: ['准备', '编译', '单测', '打包', '校验'],
  values: [14.5, 48.2, 26, 31, 8],
}
const pie = {
  type: 'pie',
  title: '本月任务分布',
  unit: '项',
  labels: ['功能迭代', '体验优化', '缺陷修复', '文档维护'],
  values: [34, 19, 17, 10],
}
const diagrams = [
  'mindmap\n  root((发布准备))\n    功能\n      文件链接\n      图表预览\n    验证\n      单元测试\n      窄窗检查\n    交付\n      版本说明\n      桌面安装包',
  'flowchart LR\n A[提交修改] --> B{测试通过？}\n B -->|是| C[进入发布队列]\n B -->|否| D[定位与修复]\n D --> A',
  'sequenceDiagram\n participant A as 客户端\n participant B as 模型\n A->>B: 发送消息\n B-->>A: 返回进度\n B-->>A: 返回结果',
  'stateDiagram-v2\n [*] --> 排队\n 排队 --> 运行\n 运行 --> 已完成\n 运行 --> 等待授权\n 等待授权 --> 运行',
  'classDiagram\n Workspace "1" --> "*" Chat\n class Chat {\n +string title\n +send()\n }',
  'erDiagram\n PROJECT ||--o{ SESSION : contains\n SESSION ||--o{ MESSAGE : has',
]
function fence(input, language = 'CCG preview') {
  const source = typeof input === 'string' ? input : JSON.stringify(input)
  return '```' + language + '\n' + source + '\n```'
}
const server = await createServer({
  cacheDir: '.qa/preview-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
let page
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--mute-audio'],
  })
  page = await browser.newPage({ viewport: { width: 980, height: 1050 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (e) => {
    if (e.type() === 'error') console.log(e.text().slice(0, 160))
  })
  await page.route('**/*', (r) => {
    const url = r.request().url()
    if (url.startsWith(base) || url.startsWith('data:')) return r.continue()
    errors.push('External request ' + url)
    return r.abort()
  })
  await page.goto(base, { timeout: 45000 })
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const app = (window.app = ui.app)
    app.status = 'ready'
    app.view = 'chat'
    app.historyOpen = false
    app.cwd = 'D:/Notes'
    app.setLang('zh')
    app.setTheme('light')
    // Production CSS quotes family names differently from dev CSS.
    document.documentElement.style.setProperty('--sans', '"Segoe UI", "Microsoft YaHei UI", sans-serif')
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => (window.copied = text),
        write: async ([item]) => (window.previewPNG = await item.getType('image/png')),
      },
    })
    window.render = (text) =>
      (app.events = [
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } },
      ])
  })
  const show = (text) =>
    page.evaluate((text) => {
      window.render(text)
    }, text)
  const prose = page.locator('.timeline .prose').last()
  const shot = async (name, target = prose) => {
    if (process.env.CCG_SCREENSHOTS)
      await target.screenshot({
        path: process.env.CCG_SCREENSHOTS + '/' + name + '.png',
        animations: 'disabled',
      })
  }
  const allImages = async (n) =>
    page.waitForFunction((n) => {
      const imgs = [...document.querySelectorAll('.timeline .diagram img')]
      return imgs.length === n && imgs.every((el) => el.complete && el.naturalWidth > 0)
    }, n)
  const checkDecision = async (img, label, multiline = false) => {
    const layout = await img.evaluate((img) => {
      const svg = new DOMParser().parseFromString(
        decodeURIComponent(img.src.slice(img.src.indexOf(',') + 1)),
        'image/svg+xml',
      )
      const node = svg.querySelector('.node[data-shape="diamond"]')
      const [top, right, bottom, left] = node.querySelector('polygon').points
      const width = right.x - left.x
      const height = bottom.y - top.y
      const text = node.querySelector('text')
      // Check both ends. A misplaced subgraph can still have one end
      // clipped to the diamond while the other floats above its rectangle.
      function onOutline(id, { x, y }) {
        if (id === node.dataset.id) {
          const distance = (Math.abs(x - top.x) * 2) / width + (Math.abs(y - left.y) * 2) / height
          return Math.abs(distance - 1) < 0.01
        }
        const rect = svg.querySelector('.node[data-id="' + id + '"] rect')
        const w = rect.width.baseVal.value
        const h = rect.height.baseVal.value
        const dx = Math.abs(x - rect.x.baseVal.value - w / 2) - w / 2
        const dy = Math.abs(y - rect.y.baseVal.value - h / 2) - h / 2
        return Math.abs(Math.max(dx, dy)) < 0.1
      }
      const edges = [...svg.querySelectorAll('.edge')]
      return {
        width,
        height,
        label: text.textContent,
        font: text.getAttribute('font-size'),
        lines: text.querySelectorAll('tspan[x]').length,
        connected:
          edges.length > 0 &&
          edges.every(
            ({ dataset, points }) =>
              onOutline(dataset.from, points[0]) && onOutline(dataset.to, points[points.length - 1]),
          ),
      }
    })
    assert.equal(layout.label.replace(/\s/g, ''), label.replace(/\s/g, ''))
    assert.equal(layout.font, '13')
    assert.equal(layout.lines > 1, multiline)
    assert.ok(layout.width / layout.height >= 1.5 && layout.height <= (multiline ? 126 : 60))
    assert.ok(layout.connected, 'Disconnected edge in diagram for ' + label)
  }
  // Check the actual SVG image. The connector should disappear behind the
  // text, without a visible stroke along either edge of the cutout.
  const checkLabels = async () => {
    const labels = await prose
      .locator('.diagram img')
      .last()
      .evaluate(async (img) => {
        await img.decode()
        const svg = new DOMParser().parseFromString(
          decodeURIComponent(img.src.slice(img.src.indexOf(',') + 1)),
          'image/svg+xml',
        )
        const box = svg.documentElement.viewBox.baseVal
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(box.width * 3)
        canvas.height = Math.round(box.height * 3)
        const ctx = canvas.getContext('2d')
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const pixel = (x, y) => ctx.getImageData(x, y, 1, 1).data.join(',')
        const background = pixel(1, 1)
        return [...svg.querySelectorAll('.edge-label rect')].map((rect) => {
          const x = (rect.x.baseVal.value + rect.width.baseVal.value / 2 - box.x) * 3
          const mid = (rect.y.baseVal.value + rect.height.baseVal.value / 2 - box.y) * 3
          // At 3x, the connector should reach within 11px of the center
          // of each single-character label but leave a clear gap at 7px.
          const hasInk = (offset) => {
            for (let y = -5; y <= 5; y++) if (pixel(x + offset * 3, mid + y) !== background) return true
            return false
          }
          for (const side of [-1, 1]) {
            if (!hasInk(side * 11)) return 'excessive gap'
            if (hasInk(side * 7)) return 'connector touching label'
          }
          for (const dy of [0, rect.height.baseVal.value]) {
            const y = Math.round((rect.y.baseVal.value + dy - box.y) * 3)
            for (let p = y - 2; p <= y + 2; p++) if (pixel(x, p) !== background) return 'visible frame'
          }
          return rect.parentElement.dataset.label
        })
      })
    assert.deepEqual(labels.sort(), ['否', '是'])
  }
  const first = [
    '过去八周，全量构建从 **68 秒** 降到 **32 秒**，增量构建从 43 秒降到 20 秒。',
    fence(line),
    fence(diagrams[0], 'mermaid'),
    fence(diagrams[1]),
  ].join('\n\n')
  const checkAxis = async (card, count) => {
    const result = await card.locator('.plot').evaluate((el) => {
      const bounds = el.getBoundingClientRect()
      const labels = [...el.querySelectorAll('.targets span')]
      const css = getComputedStyle(labels[0])
      const sin = Math.abs(new DOMMatrix(css.transform).b)
      const fits = labels.every((s, i) => {
        const rect = s.getBoundingClientRect()
        if (
          s.scrollWidth > s.clientWidth ||
          rect.left < bounds.left - 0.1 ||
          rect.right > bounds.right + 0.1 ||
          rect.bottom > bounds.bottom + 0.1
        )
          return false
        if (!i) return true
        const prev = labels[i - 1].getBoundingClientRect()
        // Tilted text can overlap in x, but never perpendicular to its baseline.
        return sin ? (rect.right - prev.right) * sin > 19.8 : rect.left > prev.right
      })
      return { fits, count: labels.length, tilted: sin > 0, overflow: el.scrollWidth - el.clientWidth }
    })
    assert.ok(result.fits && result.overflow <= 1, JSON.stringify(result))
    assert.equal(result.count, count)
    return result.tilted
  }
  // Decode the actual clipboard PNG. Counting the coloured bands on a single
  // row catches both a blank render and an export cropped to the scroller.
  const readImage = async () => {
    await page.waitForFunction(() => window.previewPNG)
    return page.evaluate(async () => {
      const png = window.previewPNG
      window.previewPNG = undefined
      const bitmap = await createImageBitmap(png)
      const { width, height } = bitmap
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      const { data } = ctx.getImageData(0, 0, width, height)
      let bands = 0
      for (let y = 0; y < height; y++) {
        let count = 0,
          last = false
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4
          const accent = data[i] - data[i + 2] > 60
          if (accent && !last) count++
          last = accent
        }
        bands = Math.max(bands, count)
      }
      const digest = await crypto.subtle.digest('SHA-256', data)
      return { type: png.type, width, height, bands, hash: Array.from(new Uint8Array(digest)) }
    })
  }
  const ranking = {
    type: 'bar',
    title: '49 道题难度排序（低→高）',
    unit: '分',
    labels: Array.from({ length: 49 }, (_, i) => (i % 8) + 1 + '-' + (i + 1)),
    values: Array.from({ length: 49 }, (_, i) => (i + 8) / 10),
  }
  await show(fence(ranking))
  const dense = prose.locator('.preview').first()
  await dense.locator('.targets span').first().waitFor()
  await dense.evaluate(async (el) => {
    el.style.maxWidth = '528px'
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  const scroller = dense.locator('.chart-scroll')
  assert.ok(await dense.locator('.targets span').first().isVisible())
  await checkAxis(dense, 49)
  const edges = () =>
    scroller.evaluate((el) => ({
      offset: el.scrollLeft,
      width: el.clientWidth,
      total: el.scrollWidth,
      axis: el.querySelector('.y-axis').getBoundingClientRect().left,
    }))
  const start = await edges()
  assert.ok(start.total > start.width && start.offset === 0)
  assert.ok(await dense.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await dense.getByRole('button', { name: '复制为图片' }).click()
  const complete = await readImage()
  assert.equal(complete.type, 'image/png')
  assert.equal(complete.bands, 49)
  assert.ok(complete.width >= start.total * 2)
  await dense.locator('.targets button').nth(47).focus()
  await page.keyboard.press('ArrowRight')
  await dense.locator('.readout').waitFor()
  assert.equal(await dense.locator('.readout strong').innerText(), ranking.labels.at(-1))
  const end = await edges()
  assert.ok(Math.abs(end.offset + end.width - end.total) <= 1 && end.axis === start.axis)
  await dense.locator('.targets span').last().waitFor()
  await shot('ranking-end', dense)
  await dense.locator('.targets button').last().click({ button: 'right' })
  await page.locator('.context-menu [data-action="copy-image"]').click()
  assert.deepEqual(await readImage(), complete)
  assert.equal((await edges()).offset, end.offset)
  await dense.getByRole('button', { name: '精简横轴标签' }).click()
  const sparse = await edges()
  assert.equal(sparse.width, sparse.total)
  assert.equal(await dense.locator('.plot rect').count(), 49)
  const ticksShown = await dense.locator('.targets span').allTextContents()
  assert.ok(ticksShown.length < 49)
  assert.equal(ticksShown[0].trim(), ranking.labels[0])
  assert.equal(ticksShown.at(-1).trim(), ranking.labels.at(-1))
  await shot('ranking-sparse', dense)
  await dense.locator('[data-copy-image]').click()
  const fitImage = await readImage()
  assert.equal(fitImage.bands, 49)
  assert.ok(fitImage.width < complete.width)
  for (const name of ['数据表', '源码']) {
    const toggle = dense.getByRole('button', { name })
    await toggle.click()
    assert.equal(await dense.locator('.axis-toggle, [data-copy-image]').count(), 0)
    await toggle.click()
  }
  await dense.getByRole('button', { name: '完整显示横轴' }).click()
  await checkAxis(dense, 49)
  await dense.evaluate((el) => (el.style.maxWidth = ''))
  // Segoe UI Variable uses a narrower "1" in Canvas than in tabular figures.
  const previousFont = await page.evaluate(() => document.documentElement.style.removeProperty('--sans'))
  const dates = ['12-12→15', '12-15→20', '12-20→24', '12-24→26', '12-26→27', '12-27→28', '12-28']
  await show(
    fence({ type: 'bar', labels: dates, values: [23.62, 18.97, 21.34, 14.9, 21.3, 22.9, 22.19] }),
  )
  const dateCard = prose.locator('.preview').first()
  await dateCard.locator('.targets span').first().waitFor()
  for (const width of [712, 395, 300, 206, 712]) {
    await prose.evaluate(async (el, width) => {
      el.style.maxWidth = width + 'px'
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, width)
    assert.equal(await checkAxis(dateCard, dates.length), width !== 712)
    await shot('dates-' + width, dateCard)
    await dateCard.locator('.targets span').nth(1).hover()
    assert.equal(await dateCard.locator('.readout strong').innerText(), dates[1])
    await page.mouse.move(0, 0)
  }
  await prose.evaluate((el, font) => {
    el.style.maxWidth = ''
    document.documentElement.style.setProperty('--sans', font)
  }, previousFont)
  const categories = [
    '回复格式',
    '进度汇报与关键决策',
    '工程原则',
    '执行环境（Windows）',
    '读图',
    '工具选择',
    '文件引用',
    '会话检索',
  ]
  await show(
    fence({
      type: 'bar',
      title: '个人 CLAUDE.md 各节规则条数',
      unit: '条',
      labels: categories,
      values: [6, 6, 4, 4, 1, 3, 3, 4],
    }),
  )
  const rules = prose.locator('.preview').first()
  await rules.locator('.targets span').last().waitFor()
  const labels = rules.locator('.targets span:visible')
  assert.deepEqual(
    (await labels.allTextContents()).map((label) => label.trim()),
    categories,
  )
  assert.ok(
    await labels.evaluateAll((nodes) =>
      nodes.every(
        (node, i) =>
          !i || node.getBoundingClientRect().left > nodes[i - 1].getBoundingClientRect().right,
      ),
    ),
  )
  await shot('categories', rules)
  await rules.getByRole('button', { name: '数据表' }).click()
  assert.ok(await rules.locator('.data').evaluate((el) => el.scrollHeight === el.clientHeight))
  await shot('categories-table', rules)
  await show(first)
  await allImages(2)
  await prose.locator('.preview').nth(1).locator('[data-copy-image]').click()
  assert.equal((await readImage()).type, 'image/png')
  await checkLabels()
  await checkDecision(prose.locator('.diagram img').last(), '测试通过？')
  await prose.locator('.plot polyline').first().waitFor()
  await shot('overview')
  const card = prose.locator('.preview').first()
  const geometry = await card.evaluate((el) => {
    const mid = (box, axis) => (axis === 'x' ? (box.left + box.right) / 2 : (box.top + box.bottom) / 2)
    const header = [...el.querySelectorAll('.caption, .unit, .controls button, .legend i')].map((item) =>
      mid(item.getBoundingClientRect(), 'y'),
    )
    const dots = [...el.querySelectorAll('.plot circle')]
    const offsets = [...el.querySelectorAll('.targets button')].map((btn, i) =>
      Math.abs(
        mid(btn.querySelector('span').getBoundingClientRect(), 'x') -
          mid(dots[i].getBoundingClientRect(), 'x'),
      ),
    )
    return { drift: Math.max(...header) - Math.min(...header), tickError: Math.max(...offsets) }
  })
  assert.ok(geometry.drift <= 1 && geometry.tickError <= 1, JSON.stringify(geometry))
  const buttons = card.locator('.targets button')
  await buttons.nth(3).hover()
  assert.match(await card.locator('.readout').innerText(), /49秒/)
  await buttons.nth(3).focus()
  await page.keyboard.press('ArrowRight')
  assert.match(await card.locator('.readout').innerText(), /54秒/)
  await card.getByRole('button', { name: '数据表' }).click()
  assert.equal(await card.locator('tr').count(), 9)
  await shot('table', card)
  await card.getByRole('button', { name: '源码' }).click()
  await prose.locator('.snippet:visible .snippet-title button').click()
  assert.equal(await page.evaluate(() => window.copied), JSON.stringify(line))
  await card.getByRole('button', { name: '源码' }).click()
  await prose.locator('.diagram').first().click()
  await page.locator('.image-viewer img').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.image-viewer img').waitFor({ state: 'hidden' })
  await page.evaluate(() => window.app.setTheme('dark'))
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.diagram img')].every((el) =>
      decodeURIComponent(el.src).includes('#2c2b28'),
    ),
  )
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.activeElement.blur())
  await checkLabels()
  await shot('overview-dark')
  await show([line, bar, pie].map((spec) => fence(spec)).join('\n\n'))
  await prose.locator('.pie').waitFor()
  assert.equal(await prose.locator('.preview:has(.pie) .axis-toggle').count(), 0)
  for (const preview of await prose.locator('.preview').all()) {
    await preview.locator('[data-copy-image]').click()
    assert.equal((await readImage()).type, 'image/png')
  }
  await shot('charts-dark')
  await page.setViewportSize({ width: 500, height: 1100 })
  await page.evaluate(() => window.app.setTheme('light'))
  await shot('charts-narrow')
  // The container resizes before ResizeObserver updates the plotted columns.
  const waitForNarrowPlots = (count) =>
    page.waitForFunction((count) => {
      const plots = [...document.querySelectorAll('.timeline .plot')]
      return (
        plots.length === count &&
        plots.every((plot) => {
          const last = plot.querySelector('.targets button:last-child')
          return (
            last &&
            plot.clientWidth < 300 &&
            Math.abs(last.getBoundingClientRect().right - plot.getBoundingClientRect().right) < 1
          )
        })
      )
    }, count)
  await page.evaluate(() => document.documentElement.style.setProperty('--width', '300px'))
  await page.evaluate(() => (document.querySelector('.timeline .prose').style.maxWidth = '300px'))
  await waitForNarrowPlots(2)
  await shot('charts-300')
  for (const c of await prose.locator('.preview').all()) {
    const fit = await c.evaluate((el) => [
      el.offsetHeight,
      el.scrollWidth - el.clientWidth,
      el.querySelector('.plot text')?.getBoundingClientRect().height,
    ])
    assert.ok(fit[0] < 250 && fit[1] === 0 && (!fit[2] || fit[2] >= 12), String(fit))
  }
  const ticks = await card.locator('.targets span').allTextContents()
  assert.deepEqual([ticks[0].trim(), ticks.at(-1).trim()], ['第1周', '第8周'])
  await show(
    fence({
      ...line,
      title: '编译与测试 Build / CI',
      unit: 'ms',
      labels: line.labels.map((_, i) => '2026-12-0' + (i + 1)),
    }),
  )
  await card.locator('.caption').getByText('编译与测试 Build / CI').waitFor()
  await page.evaluate(() => (document.querySelector('.timeline .prose').style.maxWidth = '300px'))
  await waitForNarrowPlots(1)
  await shot('mixed-narrow')
  assert.ok(await checkAxis(card, line.labels.length))
  await page.evaluate(() => {
    document.querySelector('.timeline .prose').style.maxWidth = ''
    document.documentElement.style.removeProperty('--width')
  })
  await page.setViewportSize({ width: 900, height: 1160 })
  await show(
    diagrams
      .slice(2)
      .map((d) => fence(d, 'mermaid'))
      .join('\n\n'),
  )
  await allImages(diagrams.length - 2)
  await shot('others')
  const decisions = [
    'flowchart TD\n A{通过？} --> |是| B[继续]\n A --> |否| C[返回]',
    'flowchart LR\n subgraph 验证\n A[检查] --> B{所有必需的自动化测试都已通过吗？}\n B --> C[提交]\n end',
    'flowchart RL\n A[Input] --> B{Is the release ready for review?} --> C[Publish]',
    'flowchart LR\n A --> B{手动换行<br/>继续执行？} --> C',
  ]
  await show(decisions.map((d) => fence(d, 'mermaid')).join('\n\n'))
  await allImages(decisions.length)
  const decisionImages = prose.locator('.diagram img')
  await shot('decisions')
  await checkDecision(decisionImages.nth(0), '通过？')
  await checkDecision(decisionImages.nth(1), '所有必需的自动化测试都已通过吗？', true)
  await checkDecision(decisionImages.nth(2), 'Is the release ready for review?', true)
  await checkDecision(decisionImages.nth(3), '手动换行继续执行？', true)
  const xy =
    'xychart-beta\n title "每月统计"\n x-axis [Jan,Feb,Mar]\n y-axis 0 --> 40\n bar [16,28,34]\n line [30,18,32]'
  await show(
    [
      fence(xy, 'mermaid'),
      fence('pie showData title 任务分布\n "实现" : 20\n "验证" : 10', 'mermaid'),
      fence({ ...bar, title: '相比上期', values: [-2.2, 3, 0, 4.4, -3.1] }),
    ].join('\n\n'),
  )
  await prose.locator('.pie').waitFor()
  assert.equal(await prose.locator('.plot rect').count(), 8)
  assert.equal(await prose.locator('.plot polyline').count(), 1)
  await shot('mermaid-charts')
  const unsafe = '</text><img src="https://invalid.example/a">'
  await show(
    [
      fence({ ...bar, title: unsafe }),
      fence({ ...bar, values: [1] }),
      fence(line, 'json'),
      fence('mindmap\n Root\n   ' + unsafe, 'mermaid'),
      fence('flowchart LR\n A --> B\n click B "https://invalid.example/"', 'mermaid'),
    ].join('\n\n'),
  )
  await allImages(1)
  assert.equal(await prose.locator('.snippet:visible').count(), 3)
  assert.equal(await prose.locator('img').count(), 1)
  assert.equal(await prose.locator('.caption').first().textContent(), unsafe + '（秒）')
  await show(fence(diagrams[1], 'mermaid'))
  await allImages(1)
  await prose.locator('.controls button').first().click()
  await page.locator('.image-viewer img').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.image-viewer img').waitFor({ state: 'hidden' })
  await page.evaluate(() => window.app.setLang('en'))
  await prose.getByRole('button', { name: 'Source' }).waitFor()
  await show(fence(line))
  await prose.getByRole('button', { name: 'Data table' }).waitFor()
  const streamed = fence(bar)
  await page.evaluate(async (text) => {
    const { enhance } = await import('/src/lib/fold/markdown.ts')
    const el = document.createElement('div')
    el.id = 'sample'
    document.body.append(el)
    window.msg = { lang: 'en', text: text.slice(0, -1), streaming: true }
    window.action = enhance(el, window.msg)
  }, streamed)
  const sample = page.locator('#sample')
  assert.equal(await sample.locator('.preview-host').count(), 0)
  await page.evaluate((text) => {
    window.action.update({ ...window.msg, text })
  }, streamed)
  await sample.locator('.preview').waitFor({ state: 'attached' })
  await sample.getByRole('button', { name: 'Data table' }).evaluate((el) => el.click())
  await page.evaluate((text) => {
    window.action.update({ ...window.msg, text: text + '\n\nNext.' })
  }, streamed)
  await sample.locator('table').waitFor({ state: 'attached' })
  assert.match(await sample.textContent(), /Next\./)
  await page.evaluate((text) => window.action.update({ ...window.msg, text }), fence(pie))
  await sample.locator('.pie').waitFor({ state: 'attached' })
  await page.evaluate((text) => {
    window.action.update({ ...window.msg, text })
    window.action.update({ ...window.msg, text: 'Done', streaming: false })
    window.action.destroy()
  }, fence(diagrams[0]))
  assert.equal((await sample.textContent()).trim(), 'Done')
  assert.deepEqual(errors, [])
  console.log('Charts, diagrams, compact previews, data, keyboard, zoom, theme and source passed')
} catch (e) {
  if (page)
    console.log(
      await page.evaluate(() =>
        [...document.querySelectorAll('.preview-block')].map((el) => [
          el.querySelector('.caption')?.innerText,
          el.querySelector('code')?.textContent.slice(0, 32),
        ]),
      ),
    )
  throw e
} finally {
  await browser?.close()
  await server.close()
}
