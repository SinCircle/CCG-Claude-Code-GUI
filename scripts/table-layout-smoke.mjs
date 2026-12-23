// Headless Edge, synthetic messages, no native host.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/table-layout-vite-cache',
  server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const url = server.resolvedUrls.local[0]
  browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--disable-gpu'],
  })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) =>
    route.request().url().startsWith(url) ? route.continue() : route.abort(),
  )
  await page.goto(url)
  assert.deepEqual(errors, [])
  await page.locator('.layout:not(.invisible)').waitFor()
  const source = [
    '| 目录 | 方向 | 状态 |',
    '| :--- | --- | ---: |',
    '| `16_monthly_statistics` | 汇总 Monthly statistics 的样本记录，整理过去三个月以来 monthly reports 的分类、日期与计数，比较各组指标的变化并整理后续安排。 | ⏳ 新开 |',
    '| `01_news` | 追踪编辑和发布进度。 | ⏳ 跑中 |',
    '',
    '| 维度 | 观察指标 |',
    '| --- | --- |',
    '| 响应时间 | 比较启动、恢复会话等各个场景的响应时间，记录首次操作的耗时，并留意数据随观察时间的变化。 |',
    '| 内存占用 | 对比不同长度的会话，查看反复打开同一项目时内存是否保持稳定。 |',
    '',
    '| 值 | 备注 |',
    '| --- | :---: |',
    '| 中文 English 混排 | $a^2+b^2$ |',
    '| `' + 'a_b_'.repeat(50) + '` | Code |',
    '| https://example.org/' + 'detail'.repeat(40) + ' | URL |',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '模型 `wan2.2` 的两个文件',
  ].join('\n')
  // Use the mounted app's session so lazy-loaded Markdown and the composer
  // share the production layout, without a Vite entry override or window hook.
  await page.evaluate(async (source) => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const app = ui.app
    app.view = 'chat'
    app.historyOpen = false
    app.status = 'ready'
    app.events = [
      { type: 'assistant', message: { role: 'assistant', content: source } },
      { type: 'user', uuid: 'prompt', message: { role: 'user', content: '请确认最后一行。' } },
    ]
  }, source)
  const tables = page.locator('.thread .prose table')
  await tables.nth(3).waitFor({ state: 'attached' })
  assert.equal(await tables.count(), 4)
  await tables.nth(2).locator('.katex').waitFor({ state: 'attached' })
  await page.evaluate(() => document.fonts.ready)
  const gap = await page.locator('.thread .prose p code').evaluate((code) => {
    const box = (node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return range.getBoundingClientRect()
    }
    const { left, right } = box(code)
    return Math.max(left - box(code.previousSibling).right, box(code.nextSibling).left - right)
  })
  assert.ok(gap < 1, 'Inline code left a gap in the native selection')
  for (const [width, inset] of [
    [1320, 0],
    [1024, 270],
    [510, 0],
    [360, 0],
  ]) {
    await page.setViewportSize({ width, height: 840 })
    await page.locator('#app').evaluate((el, inset) => (el.style.paddingLeft = inset + 'px'), inset)
    const layout = await page.locator('.thread').evaluate((thread) => {
      const tables = [...thread.querySelectorAll('table')]
      const [status, labels, mixed, small] = tables
      const input = document.querySelector('.composer')
      const feed = thread.closest('.scroll')
      const prompt = thread.querySelector('article.user .prompt')
      const controls = thread.querySelector('article.user .actions')
      const rect = (el) => el.getBoundingClientRect()
      const center = (el) => el.getBoundingClientRect().x + el.offsetWidth / 2
      const overflow = (el) => el.scrollWidth - el.clientWidth
      const lines = (cell) => {
        const value = cell.querySelector('.table-cell')
        return Math.round(value.offsetHeight / parseFloat(getComputedStyle(value).lineHeight))
      }
      status.scrollLeft = status.scrollWidth
      return {
        width: thread.clientWidth,
        input: input.offsetWidth,
        offset: Math.abs(center(thread) - center(input)),
        panel: getComputedStyle(document.getElementById('app')).getPropertyValue('--width').trim(),
        outside: overflow(feed),
        rightGap: rect(input).right - rect(prompt).right,
        bottomGap: rect(feed.closest('.surface')).bottom - rect(feed).bottom,
        buttonsFit: rect(controls).right <= rect(feed).left + feed.clientLeft + feed.clientWidth + 1,
        overflow: tables.map(overflow),
        moved: status.scrollLeft,
        status: [...status.tBodies[0].rows].map((row) => [...row.cells].map(lines)),
        labels: [...labels.tBodies[0].rows].map((row) => lines(row.cells[0])),
        mixed: [...mixed.tBodies[0].rows].map((row) => lines(row.cells[0])),
        right: getComputedStyle(status.rows[1].cells[2]).textAlign,
        center: getComputedStyle(mixed.rows[1].cells[1]).textAlign,
        small: small.rows[1].offsetWidth,
      }
    })
    console.log(width, inset, layout)
    assert.equal(layout.panel, '736px')
    if (width === 1320) assert.equal(layout.width, 840)
    assert.ok(layout.offset <= 1 && layout.input <= 840)
    assert.equal(layout.outside, 0)
    assert.ok(Math.abs(layout.rightGap) <= 1 && Math.abs(layout.bottomGap) <= 1)
    assert.ok(layout.buttonsFit)
    assert.deepEqual(layout.overflow.slice(1), [0, 0, 0])
    if (width === 360) assert.ok(layout.moved > 0)
    else assert.equal(layout.overflow[0], 0)
    assert.ok(layout.status.every(([name, , state]) => name === 1 && state === 1))
    assert.ok(layout.status[0][1] > 1)
    assert.deepEqual(layout.labels, [1, 1])
    assert.ok(layout.mixed[0] === 1 && layout.mixed[1] > 1 && layout.mixed[2] > 1)
    assert.match(layout.right, /right$/)
    assert.match(layout.center, /center$/)
    assert.ok(layout.small < 100)
  }
  // A taller draft must leave the latest prompt visible and the scrollbar at the bottom.
  await page.locator('.composer textarea').fill('one\ntwo\nthree\nfour\nfive')
  await page.waitForFunction(() => {
    const feed = document.querySelector('.surface .scroll')
    const prompt = feed.querySelector('article.user .prompt')
    const dock = feed.closest('.surface').querySelector('.dock')
    return (
      feed.scrollHeight > feed.clientHeight &&
      Math.abs(feed.scrollHeight - feed.clientHeight - feed.scrollTop) <= 1 &&
      prompt.getBoundingClientRect().bottom <= dock.getBoundingClientRect().top
    )
  })
  // The input stays anchored even when the last row has visual overflow
  // (for example while a panel or a tool is leaving the timeline).
  const drift = await page.locator('.surface').evaluate(async (pane) => {
    const feed = pane.querySelector('.scroll')
    const box = pane.querySelector('.composer .box')
    const gap = () => pane.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom
    const start = gap()
    const overflow = document.createElement('div')
    overflow.style.cssText = 'position:absolute;top:100%;height:400px;width:1px'
    feed.querySelector('.content').append(overflow)
    let drift = 0
    for (const fraction of [0, 0.5, 1, 0.85, 1]) {
      feed.scrollTop = fraction * (feed.scrollHeight - feed.clientHeight)
      await new Promise(requestAnimationFrame)
      drift = Math.max(drift, Math.abs(gap() - start))
    }
    overflow.remove()
    return { start, drift }
  })
  assert.ok(drift.start >= 8 && drift.start <= 22 && drift.drift <= 1, JSON.stringify(drift))
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  await server.close()
}
