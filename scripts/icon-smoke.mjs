// Render the production Svelte component into an offline comparison sheet.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { compile } from 'svelte/compiler'
import { createServer } from 'vite'

const groups = [
  ['Read', '读取文件'],
  ['Image', '读取图片'],
  ['Write', '写入文件'],
  ['Edit', '修改文件'],
  ['Files', '批量读取'],
  ['Grep', '搜索内容'],
  ['Glob', '查找文件'],
  ['ToolSearch', '查找工具'],
  ['Bash', '执行命令'],
  ['WebSearch', '联网搜索'],
  ['WebFetch', '获取网页'],
  ['Agent', '子代理'],
  ['Workflow', '工作流'],
  ['TodoWrite', '待办清单'],
  ['TaskCreate', '创建任务'],
  ['EnterPlanMode', '计划模式'],
  ['Monitor', '监控'],
  ['AskUserQuestion', '提问'],
  ['Skill', '技能'],
  ['mcp__client__tool', 'MCP'],
  ['Retry', '重试'],
  ['MultiEdit', '多处编辑'],
  ['NotebookEdit', '笔记本编辑'],
  ['ListAgents', '列出代理'],
  ['TaskList', '列出任务'],
  ['TaskStop', '停止任务'],
  ['PowerShell', 'PowerShell'],
  ['Search', '搜索'],
  ['Other', '其他工具'],
]
const file = 'src/lib/fold/ToolIcon.svelte'
const server = await createServer({
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
})
let browser
try {
  const { render } = await server.ssrLoadModule('svelte/server')
  const Component = (await server.ssrLoadModule('/' + file)).default
  const css = compile(readFileSync(file, 'utf8'), { filename: file, css: 'external' }).css.code
  const icon = (name, active) => render(Component, { props: { name, active } }).body
  const labels = new Map(groups)
  const tiles = groups
    .map(([name, label]) => '<div><span>' + icon(name, true) + '</span>' + label + '</div>')
    .join('')
  const theme = `:root{color-scheme:light dark;--paper:#faf9f7;--ink:#393834;--muted:#747471;--line:#e7e6e1}
  @media(prefers-color-scheme:dark){:root{--paper:#222220;--ink:#e5e4df;--muted:#b5b2a9;--line:#3b3a37}}
  body{background:var(--paper);color:var(--ink);font:14px/1.5 "Segoe UI","Microsoft YaHei UI",sans-serif;margin:0}`
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CCG · 工具图标</title><style>
  ${theme}
  main{max-width:760px;margin:auto;padding:42px 32px}
  header{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);padding-bottom:16px;margin-bottom:15px}
  h1{font:600 18px/1.4 "Segoe UI","Microsoft YaHei UI",sans-serif;margin:0}
  small{font-size:13px;color:var(--muted)}
  section{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px 0}
  section div{display:flex;gap:12px;padding:13px 0;align-items:center}
  span{color:var(--muted);display:grid;place-items:center;width:20px}
  @media(max-width:630px){main{padding:24px}section{grid-template-columns:repeat(2,minmax(0,1fr))}}
  svg{stroke-width:1.6}
  ${css}
  </style><main><header><h1>工具图标</h1><small>CCG &nbsp;·&nbsp; 16 px</small></header><section>${tiles}</section></main></html>`
  const samples = ['Bash', 'PowerShell', 'WebSearch', 'WebFetch', 'EnterPlanMode'].map((name) => {
    const svg = icon(name, true)
    return `<tr><th scope="row">${labels.get(name)}</th><td>${svg}</td><td>${svg}</td></tr>`
  })
  const motionHtml = `<!doctype html><html lang="zh"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>CCG · 图标动效</title>
  <style>
  ${theme}
  main{max-width:512px;padding:clamp(20px,7vh,64px) 24px;margin:auto}
  header{display:flex;align-items:center;gap:6px;margin-bottom:20px}
  h1{margin:0 auto 0 0;font-size:18px;font-weight:600}
  button{font:inherit;font-size:13px;color:var(--ink);min-width:58px;height:30px;cursor:pointer;
    border-radius:8px;background:transparent;border:1px solid var(--line)}
  button:hover,button[aria-pressed=true]{background:var(--line)}
  button:focus-visible{outline:2px solid var(--muted);outline-offset:2px}
  table{width:100%;table-layout:fixed;border-spacing:0}
  th,td{padding:0;font-weight:400;text-align:center}
  th:first-child{text-align:left;width:42%}
  thead th{color:var(--muted);font-size:12px;padding-bottom:10px;font-variant-numeric:tabular-nums}
  tbody :is(th,td){box-shadow:inset 0 1px var(--line);height:88px}
  td svg{margin:auto;color:var(--muted)}
  td:last-child svg{width:48px;height:48px}
  @media(max-height:530px){main{padding-block:16px}header{margin-bottom:12px}tbody :is(th,td){height:68px}}
  @media(prefers-reduced-motion:reduce){button{display:none}}
  ${css}
  </style><main>
  <header><h1>图标动效</h1>
    <button id="slow" aria-pressed="false" aria-label="半速播放">0.5×</button>
    <button id="play">暂停</button>
  </header>
  <table><thead><tr><th>工具</th><th>16 px</th><th>48 px</th></tr></thead>
    <tbody>${samples.join('')}</tbody></table>
  </main>
  <script>
    const play = document.getElementById('play')
    const slow = document.getElementById('slow')
    const tracks = () => document.querySelector('table').getAnimations({subtree:true})
    let paused = false
    play.onclick = () => {
      paused = !paused
      for (const animation of tracks()) paused ? animation.pause() : animation.play()
      play.textContent = paused ? '播放' : '暂停'
    }
    slow.onclick = () => {
      const half = slow.getAttribute('aria-pressed') !== 'true'
      for (const animation of tracks()) animation.updatePlaybackRate(half ? 0.5 : 1)
      slow.setAttribute('aria-pressed', String(half))
    }
  </script></html>`
  mkdirSync('.qa', { recursive: true })
  mkdirSync('previews', { recursive: true })
  writeFileSync('previews/tool-motion.html', motionHtml)
  browser = await chromium.launch({ headless: true, channel: 'msedge' })
  const page = await browser.newPage({
    viewport: { width: 826, height: 434 },
    deviceScaleFactor: 1.5,
    reducedMotion: 'no-preference',
  })
  await page.setContent(html)
  const state = await page.evaluate(() =>
    [...document.querySelectorAll('svg')].map((el) => {
      const animations = el.getAnimations({ subtree: true })
      const nodes = [el, ...el.querySelectorAll('*')]
      // Only independently animated, solid dots count. A moving magnifier
      // outline or a static dot in a robot antenna is part of the glyph.
      const movingDot = animations.some(({ effect }) => {
        const target = effect.target
        if (!target.matches('circle')) return false
        const style = getComputedStyle(target)
        return style.fill !== 'none' && target.r.baseVal.value <= 2
      })
      animations.forEach((animation) => animation.pause())
      const frames = Array.from({ length: 12 }, (_, i) => {
        for (const a of animations) a.currentTime = i * 150
        const styles = nodes.map((n) => getComputedStyle(n))
        return {
          geometry: styles
            .map((s) => [
              s.d,
              s.transform,
              s.offsetDistance,
              s.strokeDashoffset,
              s.strokeDasharray,
              s.cx,
              s.cy,
              s.r,
              s.x,
              s.y,
              s.height,
              s.width,
            ])
            .join('|'),
          appearance: styles.map((s) => [s.stroke, s.strokeWidth, s.opacity, s.fill, s.color]).join('|'),
        }
      })
      return {
        name: el.dataset.tool,
        movingDot,
        stroke: getComputedStyle(el).strokeWidth,
        motion: animations.length,
        geometry: new Set(frames.map((x) => x.geometry)).size,
        appearance: new Set(frames.map((x) => x.appearance)).size,
      }
    }),
  )
  assert.equal(state.length, groups.length)
  const easingIssues = await page.evaluate(() => {
    const issues = []
    const curved = (easing) => {
      const prefix = 'cubic-bezier('
      if (!easing.startsWith(prefix)) return false
      const [x1, y1, x2, y2] = easing.slice(prefix.length, -1).split(',').map(Number)
      return x1 !== y1 || x2 !== y2
    }
    for (const anim of document.getAnimations()) {
      const timing = anim.effect.getTiming()
      if (timing.direction !== 'normal' || timing.duration !== 1800 || timing.iterations !== Infinity)
        throw Error('Irregular animation cycle on ' + anim.animationName)
      const frames = anim.effect.getKeyframes()
      if ([timing, ...frames].some((frame) => frame.easing.includes('step')))
        throw Error('Stepped motion on ' + anim.animationName)
      // CSS usually places easing on each outgoing segment, leaving the whole
      // effect linear. The last keyframe has no outgoing segment.
      const segments = frames.slice(0, -1).map((frame) => frame.easing)
      if (!curved(timing.easing) && (!segments.length || !segments.every(curved))) {
        const tool = anim.effect.target.closest('svg').dataset.tool
        issues.push({ tool, animation: anim.animationName, easing: timing.easing, segments })
      }
    }
    // A terminal scroll can wrap at the loop seam, never reverse within a cycle.
    for (const name of ['Bash', 'PowerShell']) {
      const rows = document.querySelector('svg[data-tool="' + name + '"] .commands')
      if (!rows) throw Error('Missing terminal command group on ' + name)
      const animations = rows.getAnimations()
      const frame = rows.closest('.terminal').querySelector('rect').getCTM()
      const slope = frame.c / frame.d
      if (name === 'PowerShell' ? slope >= -0.15 : Math.abs(slope) > 0.001)
        throw Error('Unexpected frame angle on ' + name)
      let first, previous
      for (let ms = 0; ms < 1800; ms++) {
        for (const animation of animations) animation.currentTime = ms
        const point = new DOMPoint(8, 8).matrixTransform(rows.getCTM())
        if (ms === 0) first = point
        else if (point.y > previous.y + 0.0001) throw Error(name + ' scrolled back at ' + ms + 'ms')
        if (Math.abs(point.x - first.x - slope * (point.y - first.y)) > 0.001)
          throw Error(name + ' drifted away from its frame at ' + ms + 'ms')
        previous = point
      }
      if (first.y - previous.y < 1) throw Error(name + ' did not scroll')
    }
    return issues
  })
  // The arrowhead grows in both directions from the endpoint of the map route.
  await page.locator('[data-tool="EnterPlanMode"]').evaluate((map) => {
    const route = map.querySelector('.route')
    const head = map.querySelector('.north')
    const animations = map.getAnimations({ subtree: true })
    let drawing = false
    let complete = false
    for (let ms = 0; ms < 1800; ms += 10) {
      for (const a of animations) a.currentTime = ms
      const offset = parseFloat(getComputedStyle(route).strokeDashoffset)
      const style = getComputedStyle(head)
      const arm = parseFloat(style.strokeDasharray) / 2
      if (style.transform !== 'none' || Math.abs(arm - parseFloat(style.strokeDashoffset) - 1) > 0.001)
        throw Error('Plan arrow lost its fixed tip at ' + ms + 'ms')
      if (offset > 0 && arm > 0) throw Error('Arrowhead appeared ahead of the route')
      if (offset === 0 && arm > 0 && arm < 1) drawing = true
      if (offset === 0 && arm === 1) complete = true
    }
    if (!drawing || !complete) throw Error('Expected a drawn and then complete plan arrow')
  })
  // Check the actual interpolated SVG geometry, including the part of the
  // loop where a longitude leaves the visible hemisphere.
  const projection = await page.locator('[data-tool="WebSearch"] .globe').evaluate((grid) => {
    const animation = grid.getAnimations()[0]
    const coords = (path) =>
      getComputedStyle(path)
        .d.split('M')
        .slice(1)
        .map((arc) => arc.match(/-?[\d.]+/g).map(Number))
    const [north, south] = coords(grid.previousElementSibling)
    if (!(north[13] < north[1] && south[13] > south[1])) throw Error('Inverted latitude curvature')
    const limb = Math.acos(1 / 4)
    const positions = []
    let crossings = 0
    let onRight = 0
    let maxError = 0
    for (let ms = 0; ms <= 1800; ms += 10) {
      // Read the outgoing paths just before CSS resets their identities.
      animation.currentTime = Math.min(ms, 1799.99)
      const t = ms / 1800
      const phase = 2 * (t - (0.72 * Math.sin(2 * Math.PI * t)) / (2 * Math.PI))
      const arcs = coords(grid)
      if (arcs.length !== 4) throw Error('Missing meridian')
      const right = arcs.filter((arc) => arc[12] >= 8).length
      if (ms > 0) {
        if (right < onRight) throw Error('Globe reversed at ' + ms + 'ms')
        crossings += right - onRight
      }
      onRight = right
      // Track the whole grid, since each individual arc slows near the rim.
      if (ms % 150 === 0) positions.push(arcs.reduce((sum, arc) => sum + arc[12], 0))
      arcs.forEach((arc, i) => {
        const angle = Math.max(-limb, Math.min(limb, ((i - 2.5 + phase) * Math.PI) / 3))
        // The midpoint of each four-cubic arc is the equator intersection.
        const dx = (6.5 * Math.sqrt(15) * Math.sin(angle)) / (4 - Math.cos(angle))
        maxError = Math.max(maxError, Math.hypot(arc[12] - 8 - dx, arc[13] - 8))
        if (Math.abs(arc[1] + arc[25] - 16) > 0.002) throw Error('Meridian lost polar symmetry')
      })
    }
    if (crossings !== 2) throw Error('Expected two meridians per cycle, saw ' + crossings)
    const travel = positions.slice(1).map((x, i) => x - positions[i])
    return { maxError, travel }
  })
  console.log('Globe equator, error and travel per 150 ms (px)', projection)
  const { maxError, travel } = projection
  assert.ok(maxError < 0.06)
  assert.ok(travel[0] > 0 && travel[5] > 4 * travel[0], 'Expected a visible change in globe speed')
  for (let i = 0; i < 6; i++) {
    if (i) assert.ok(travel[i] > travel[i - 1], 'Repeated acceleration within a turn')
    assert.ok(Math.abs(travel[i] - travel.at(-1 - i)) < 0.01, 'Uneven globe slowdown')
  }
  const checkDownload = () =>
    page.locator('[data-tool="WebFetch"] .downloads').evaluate((group) => {
      if (group.childElementCount !== 1) throw Error('Expected a single download arrow')
      const arrow = group.firstElementChild
      const [loop] = arrow.getAnimations()
      const { duration, delay } = loop?.effect.getTiming() ?? { duration: 1, delay: 0 }
      let previousTip = 0
      for (let ms = 0; ms < duration; ms += 5) {
        if (loop) loop.currentTime = ms - delay
        const { y, height, width } = arrow.getBBox()
        const length = arrow.getTotalLength()
        const tail = arrow.getPointAtLength(0)
        const tip = arrow.getPointAtLength((length + height) / 2)
        // The vertical shaft spans the height, then two equal diagonals meet at its foot.
        if (
          Math.abs(length - height - Math.SQRT2 * width) > 0.01 ||
          Math.hypot(tail.x - 8, tail.y - y) > 0.01 ||
          Math.hypot(tip.x - 8, tip.y - y - height) > 0.01 ||
          tip.y < previousTip ||
          ((!loop || ms === duration / 2) && (height < 5 || width < 4))
        )
          throw Error('Malformed or detached download arrow at ' + ms + 'ms')
        previousTip = tip.y
      }
    })
  await checkDownload()
  const failed = state.filter(
    (icon) => !icon.motion || icon.geometry < 2 || icon.appearance !== 1 || icon.stroke !== '1px',
  )
  console.log(state.map((x) => x.name + ' ' + x.geometry).join(', '))
  await page.evaluate(() => document.getAnimations().forEach((a) => (a.currentTime = 630)))
  await page.screenshot({ path: '.qa/icons-light.png', fullPage: true })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: '.qa/icons-dark.png', fullPage: true })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0)
  await checkDownload()
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
  await page.setContent(
    html.replace(
      /<section>.*<\/section>/s,
      '<section>' + groups.map(([name]) => icon(name, false)).join('') + '</section>',
    ),
  )
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0)
  await checkDownload()

  // Compare the actual painted silhouettes, including dash gaps and transforms.
  const focus = [
    'Grep',
    'AskUserQuestion',
    'Retry',
    'ListAgents',
    'WebFetch',
    'Bash',
    'PowerShell',
    'WebSearch',
    'EnterPlanMode',
    'Workflow',
    'mcp__client__tool',
    'Write',
  ]
  const cycle = Array.from({ length: 9 }, (_, i) => i * 200)
  async function sheet(target, names, times, audit = false) {
    const rows = names.map((name) => {
      const active = icon(name, true)
      return `<div><b>${labels.get(name)}</b>${icon(name, false)}${active.repeat(times.length)}</div>`
    })
    const layout = `<style>
      article{width:max-content;padding:16px;color:var(--muted)}
      article div{display:grid;grid-template-columns:92px repeat(${times.length + 1},44px);place-items:center;height:${audit ? 28 : 36}px}
      article b{justify-self:start;font-weight:400;color:var(--ink)}
      article div:first-child{font-size:12px;border-bottom:1px solid var(--line)}
      ${audit ? 'article svg{outline:1px solid #e9e8e4;background:#f6f5f2}' : ''}
      </style><article><div><b>工具</b><label>静态</label>
      ${times.map((ms) => '<label>' + (ms / 1000).toFixed(1) + 's</label>').join('')}
      </div>${rows.join('')}</article>`
    await target.setContent(html.replace(/<main>.*<\/main>/s, layout))
    await target.evaluate((times) => {
      for (const row of document.querySelectorAll('article > div')) {
        row.querySelectorAll('svg.active').forEach((svg, i) => {
          svg.dataset.ms = times[i]
          for (const a of svg.getAnimations({ subtree: true })) {
            a.pause()
            a.currentTime = times[i]
          }
        })
      }
    }, times)
    const path = audit ? '.qa/icons-audit.png' : '.qa/icons-frames.png'
    const png = await target.locator('article').screenshot({ path })
    return target.evaluate(
      async ({ url, audit }) => {
        const image = new Image()
        image.src = url
        await image.decode()
        const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
        context.canvas.width = image.width
        context.canvas.height = image.height
        context.drawImage(image, 0, 0)
        const size = 16 * devicePixelRatio
        const origin = document.querySelector('article').getBoundingClientRect()
        const mask = (svg) => {
          const { x, y } = svg.getBoundingClientRect()
          const left = Math.round((x - origin.x) * devicePixelRatio)
          const top = Math.round((y - origin.y) * devicePixelRatio)
          const pixels = context.getImageData(left, top, size, size).data
          return Array.from({ length: size * size }, (_, i) => pixels[i * 4] < 205)
        }
        if (audit) {
          // At 2x the outer pixel band measures exactly half a CSS pixel.
          // Log antialiased contacts for visual review without failing the run.
          const contacts = {}
          for (const svg of document.querySelectorAll('article svg')) {
            const edge = mask(svg).filter(
              (ink, i) =>
                ink && (i < size || i >= size * (size - 1) || i % size === 0 || i % size === size - 1),
            ).length
            if (edge) (contacts[svg.dataset.tool] ??= []).push((svg.dataset.ms ?? 'idle') + ':' + edge)
          }
          return contacts
        }
        const masks = (name) =>
          Array.from(document.querySelectorAll('article svg[data-tool="' + name + '"]'), mask)
        const diff = (a, b) => a.filter((ink, i) => ink !== b[i]).length
        const ps = masks('PowerShell')
        const difference = masks('Bash').map((ink, i) => diff(ink, ps[i]))
        const loops = [
          'Bash',
          'PowerShell',
          'WebSearch',
          'ListAgents',
          'WebFetch',
          'EnterPlanMode',
          'mcp__client__tool',
        ].map((name) => {
          const at = (ms) =>
            mask(document.querySelector('article svg[data-tool="' + name + '"][data-ms="' + ms + '"]'))
          const start = at(0)
          const seams = [1800, 3600, 5400].map((ms) => diff(start, at(ms)))
          return { name, seams, motion: diff(at(1800), at(2400)) }
        })
        const coverage = masks('Retry').map((mask) => {
          const sectors = new Set()
          const center = (size - 1) / 2
          mask.forEach((ink, k) => {
            const x = (k % size) - center,
              y = Math.floor(k / size) - center
            if (ink && Math.hypot(x, y) >= size / 4)
              sectors.add(Math.floor((Math.atan2(y, x) * 12) / Math.PI))
          })
          return sectors.size
        })
        return { coverage, difference, loops }
      },
      { url: 'data:image/png;base64,' + png.toString('base64'), audit },
    )
  }
  const audit = await browser.newPage({
    viewport: { width: 600, height: 880 },
    deviceScaleFactor: 2,
    colorScheme: 'light',
    reducedMotion: 'no-preference',
  })
  const contacts = await sheet(audit, [...labels.keys()], cycle, true)
  console.log('Ink in outer 0.5 CSS px (ms:pixel count)', contacts)
  await audit.close()
  await page.setViewportSize({ width: 826, height: 490 })
  const { coverage, difference, loops } = await sheet(page, focus, [...cycle, 1800, 2400, 3600, 5400])
  console.log('Retry ring sectors', coverage, 'Terminal pixel differences', difference)
  assert.ok(
    coverage.every((n) => n >= 16),
    'Retry arc coverage (out of 24 sectors): ' + coverage,
  )
  assert.ok(
    difference.every((n) => n >= 16),
    'Terminal silhouette differences: ' + difference,
  )
  console.log('Painted loop seams and second-cycle pixel differences', loops)
  for (const { name, seams, motion } of loops) {
    assert.deepEqual(seams, [0, 0, 0], name + ' changed at a loop boundary')
    assert.ok(motion >= 8, name + ' barely moved during the second cycle: ' + motion)
  }
  assert.deepEqual(easingIssues, [], 'Expected non-linear cubic easing on every animation')
  assert.deepEqual(
    state.filter((icon) => icon.movingDot && icon.name !== 'Workflow').map((icon) => icon.name),
    [],
    'Only Workflow should animate individual dots',
  )
  assert.deepEqual(failed, [])
  writeFileSync('previews/tool-icons.html', html)
  console.log('Verified geometry, stable colors and weight, idle state and reduced motion.')
} finally {
  await browser?.close()
  await server.close()
}
