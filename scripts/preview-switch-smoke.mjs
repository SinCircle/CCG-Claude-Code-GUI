// Headless Edge only. Replay two Write calls in one live tool group, without Tauri or the CLI.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const root = resolve('node_modules')
const cacheDir = await mkdtemp(join(root, '.ccg-preview-'))
let server, browser
try {
  server = await createServer({
    cacheDir,
    plugins: [
      {
        name: 'preview-fixture',
        enforce: 'pre',
        load(id) {
          if (!id.endsWith('/src/main.ts')) return
          return `
          import { mount } from 'svelte'
          import './theme.css'
          import { ui } from './lib/session.svelte.ts'
          import Timeline from './lib/fold/Timeline.svelte'
          mount(Timeline, {
            target: document.getElementById('app'),
            props: { get events() { return ui.app.events }, embedded: location.search === '?agent',
              get runningCommands() { return ui.app.runningCommands },
              busy: true, lang: 'en', cwd: 'D:/demo' },
          })
        `
        },
      },
    ],
    server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
  })
  await server.listen()
  const url = server.resolvedUrls.local[0]
  // Headless GPU warm-up can skip a whole 180 ms transition on the first paint.
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-gpu'] })
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const page = await browser.newPage({
      reducedMotion,
      locale: 'en-US',
      viewport: { width: 740, height: 640 },
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(12000)
    await page.route('**/*', (route) =>
      route.request().url().startsWith(url) ? route.continue() : route.abort(),
    )
    await page.goto(url)
    await page.locator('.timeline').waitFor({ state: 'attached' })
    const before = Array.from({ length: 7 }, (_, i) => 'const first' + i + ' = ' + i).join('\n')
    const after = 'const second = 2'
    await page.evaluate(async (content) => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      const earlier = Array.from({ length: 24 }, (_, i) => {
        const id = 'read-' + i
        return { type: 'tool_use', id, name: 'Read', input: { file_path: id + '.ts' } }
      })
      ui.app.events = [
        { type: 'user', message: { content: 'Write two files' } },
        { type: 'assistant', message: { content: earlier } },
        {
          type: 'user',
          message: {
            content: earlier.map(({ id }) => ({
              type: 'tool_result',
              tool_use_id: id,
              content: 'ok',
            })),
          },
        },
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', name: 'Write', id: 'a', input: { file_path: 'first.ts', content } },
            ],
          },
        },
      ]
    }, before)
    await page.locator('.preview-frame .changes.compact').waitFor()
    await page.waitForFunction(() => {
      const frame = document.querySelector('.preview-frame')
      return frame?.offsetHeight > 100 && !frame.getAnimations({ subtree: true }).length
    })
    const samples = await page.evaluate(async (content) => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      const app = ui.app
      const original = document.querySelector('.preview-frame')
      const frames = []
      let stage = 'initial'
      const sample = () => {
        const all = document.querySelectorAll('.preview-frame')
        const frame = all[0]
        const lines = frame?.querySelector('.lines')
        frames.push({
          stage,
          stable: all.length === 1 && frame === original && !frame.inert,
          height: frame?.getBoundingClientRect().height,
          frameOpacity: frame && Number(getComputedStyle(frame).opacity),
          inkOpacity: lines && Number(getComputedStyle(lines).opacity),
          name: document.querySelector('.summary.live .filename')?.innerText,
          code: lines && [...lines.querySelectorAll('code')].map((el) => el.textContent).join('\n'),
        })
      }
      const stream = (type, fields) => ({ type: 'stream_event', event: { type, index: 0, ...fields } })
      const delta = (partial_json) =>
        stream('content_block_delta', { delta: { type: 'input_json_delta', partial_json } })
      // Sample actual paints, including the interval before the new file has any lines.
      let raf
      const watch = () => {
        sample()
        raf = requestAnimationFrame(watch)
      }
      const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      watch()
      stage = 'empty'
      app.events = [
        ...app.events,
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] },
        },
        stream('message_start', { message: { id: 'next' } }),
        stream('content_block_start', {
          content_block: { type: 'tool_use', name: 'Write', id: 'b', input: {} },
        }),
      ]
      await delay(100)
      stage = 'path'
      app.events = [...app.events, delta('{"file_path":"second.ts",')]
      await delay(100)
      stage = 'body'
      app.events = [...app.events, delta('"content":' + JSON.stringify(content) + '}')]
      await delay(420)
      cancelAnimationFrame(raf)
      sample()
      return frames
    }, after)

    assert.deepEqual(errors, [])
    assert.ok(samples.some((s) => s.stage === 'empty') && samples.some((s) => s.stage === 'path'))
    let next = false
    for (const s of samples) {
      assert.ok(
        s.stable && s.height > 0 && s.frameOpacity >= 0.99 && s.inkOpacity > 0.5,
        JSON.stringify(s),
      )
      next ||= s.stage === 'body' && s.name === 'second.ts'
      assert.equal(s.name, next ? 'second.ts' : 'first.ts', JSON.stringify(s))
      assert.equal(s.code, next ? after : before, JSON.stringify(s))
    }
    assert.ok(next, 'Second file never appeared')
    const start = samples[0].height
    const end = samples.at(-1).height
    assert.ok(start > end + 80)
    const intermediate = new Set(
      samples.filter((s) => s.height < start - 1 && s.height > end + 1).map((s) => s.height),
    )
    assert.ok(samples.every((s) => s.height >= end - 1 && s.height <= start + 1))
    if (reducedMotion === 'reduce') {
      assert.equal(intermediate.size, 0)
      assert.ok(samples.every((s) => s.inkOpacity === 1))
    } else {
      assert.ok(intermediate.size >= 2, 'Height jumped between files')
      assert.ok(
        samples.some((s) => s.inkOpacity < 0.98),
        'Missing transition on the new lines',
      )
    }
    console.log(reducedMotion, {
      frames: samples.length,
      start,
      end,
      intermediate: intermediate.size,
    })
    const toggle = page.locator('.summary.live')
    const list = page.locator('.summary.live + .fold-body')
    await toggle.click()
    await list.locator('.items').waitFor()
    await page.waitForFunction(() => !document.querySelector('.fold-body').getAnimations().length)
    assert.equal(await list.locator('.tool').count(), 26)
    assert.equal(await list.locator('.preview-frame').count(), 0)
    const gap = await list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
    assert.ok(Math.abs(gap) <= 1, 'The newest tool must be visible: ' + gap)
    const row = list.locator('.tool').last()
    await row.getByText('second.ts', { exact: true }).waitFor()
    await row.locator('button.line').click()
    await row.locator('.changes:not(.compact)').waitFor()
    assert.equal(await list.locator('.preview-frame').count(), 1)
    assert.equal(await row.locator('.changes code').first().textContent(), after)
    await toggle.click()
    await list.locator('.changes.compact').waitFor()
    await toggle.click()
    await list.locator('.items').waitFor()
    assert.equal(await list.locator('.preview-frame').count(), 0)
    await page.waitForFunction(() => !document.querySelector('.fold-body').getAnimations().length)
    for (const height of [640, 487]) {
      await page.setViewportSize({ width: 740, height })
      const group = page.locator('.timeline > section')
      const layout = await group.evaluate((node) => {
        const head = node.querySelector('.summary')
        const body = node.querySelector('.fold-body')
        const top = head.getBoundingClientRect().top
        body.scrollTop = body.scrollHeight
        return {
          height: node.getBoundingClientRect().height,
          headerShift: head.getBoundingClientRect().top - top,
          scroll: body.scrollTop,
          overscroll: getComputedStyle(body).overscrollBehaviorY,
        }
      })
      assert.ok(Math.abs(layout.height - height / 2) < 1)
      assert.equal(layout.headerShift, 0)
      assert.ok(layout.scroll > 0)
      assert.equal(layout.overscroll, 'auto')
    }
    // Give the outer transcript room to scroll in both directions.
    const body = page.locator('.timeline > section > .fold-body')
    const beforeWheel = await body.evaluate((el) => {
      const outer = document.getElementById('app')
      outer.style.cssText = 'height: 100dvh; overflow-y: auto; display: block'
      el.closest('.timeline').style.paddingBlock = '100dvh'
      el.scrollTop = 0
      el.parentElement.scrollIntoView({ block: 'center', behavior: 'instant' })
      return outer.scrollTop
    })
    assert.ok(beforeWheel > 100)
    await body.hover({ position: { x: 40, y: 30 } })
    await page.mouse.wheel(0, -100)
    await page.waitForFunction((top) => document.getElementById('app').scrollTop < top, beforeWheel)
    assert.equal(await body.evaluate((el) => el.scrollTop), 0)

    // Complete this turn and open a plain live list alongside the old process.
    await page.evaluate(async () => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      const reads = ui.app.events[1].message.content.map((item) => ({
        ...item,
        id: 'new-' + item.id,
      }))
      ui.app.events = [
        ...ui.app.events.slice(0, 3),
        { type: 'result', duration_ms: 5000, result: 'Done' },
        { type: 'user', message: { content: 'Read again' } },
        { type: 'assistant', message: { content: reads } },
      ]
    })
    // Let the outgoing tool list leave before Ctrl+O opens the next one.
    await list.waitFor({ state: 'detached' })
    await page.locator('.process > .summary').waitFor()
    await page.keyboard.press('Control+o')
    const live = page.locator('.summary.live + .fold-body')
    await live.waitFor()
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.fold-body')].every((el) => !el.getAnimations().length),
    )
    assert.equal(await page.locator('.process-body').evaluate((el) => el.scrollTop), 0)
    await checkToolArrival(live, reducedMotion)
    const scrolled = await live.evaluate((el) => {
      const initial = el.scrollTop
      el.scrollTop = 60
      return { initial, max: el.scrollHeight - el.clientHeight }
    })
    assert.ok(
      scrolled.initial > 0 && Math.abs(scrolled.max - scrolled.initial) <= 1,
      JSON.stringify(scrolled),
    )
    await page.evaluate(async () => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      const item = { type: 'tool_use', id: 'more', name: 'Read', input: { file_path: 'more.ts' } }
      ui.app.events = [...ui.app.events, { type: 'assistant', message: { content: [item] } }]
    })
    await live.getByText('more.ts', { exact: true }).waitFor({ state: 'attached' })
    assert.equal(await live.evaluate((el) => el.scrollTop), 60)
    const header = page.locator('.summary.live')
    await header.click()
    await live.waitFor({ state: 'detached' })
    const reopened = await header.evaluate(async (button) => {
      button.click()
      await new Promise(requestAnimationFrame)
      return button.nextElementSibling.scrollTop
    })
    assert.ok(reopened > scrolled.initial, 'Reopening should start at the newest rows on frame one')
    await header.click()
    await live.waitFor({ state: 'detached' })
    await checkImageDisclosure(page, reducedMotion)
    await checkReportContinuation(page)
    await checkBackgroundReport(page)
    await checkThinkingAfterTools(page)
    assert.deepEqual(errors, [])
    await page.close()
  }
  const agent = await browser.newPage({ reducedMotion: 'reduce', locale: 'en-US' })
  const errors = []
  agent.on('pageerror', (e) => errors.push(e.message))
  await agent.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()))
  await agent.goto(url + '?agent')
  await agent.locator('.timeline.embedded').waitFor({ state: 'attached' })
  await checkThinkingAfterTools(agent, true)
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  await server?.close()
  if (dirname(cacheDir) === root) await rm(cacheDir, { recursive: true, force: true })
}

async function checkToolArrival(live, motion) {
  const trace = await live.evaluate(async (body) => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const list = body.querySelector('.items')
    const previous = [...list.querySelectorAll('.tool')]
    const height = list.offsetHeight
    const call = { type: 'tool_use', id: 'added', name: 'Read', input: { file_path: 'added.ts' } }
    const thought = { type: 'thinking', thinking: 'Check one more file' }
    ui.app.events = [...ui.app.events, { type: 'assistant', message: { content: [thought, call] } }]
    const steps = new Set()
    const start = performance.now()
    do {
      await new Promise(requestAnimationFrame)
      steps.add(list.offsetHeight - height)
    } while (performance.now() - start < 360)
    const rows = list.querySelectorAll('.tool')
    return {
      heights: [...steps],
      gap: body.scrollHeight - body.clientHeight - body.scrollTop,
      stable: previous.every((row, i) => rows[i] === row),
      added: rows.length - previous.length,
    }
  })
  assert.ok(trace.stable && trace.added === 1, JSON.stringify(trace))
  const end = trace.heights.at(-1)
  assert.ok(end > 0, JSON.stringify(trace))
  const steps = trace.heights.filter((h) => h > 0 && h < end)
  assert.ok(motion === 'reduce' ? !steps.length : steps.length >= 2, JSON.stringify(trace))
  assert.ok(Math.abs(trace.gap) <= 1, JSON.stringify(trace))

  // Expanding an existing result is inspection, not an incoming call.
  const detail = live.locator('.tool').last().locator('button.line')
  await live.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const result = { type: 'tool_result', tool_use_id: 'added', content: 'output\n'.repeat(50) }
    ui.app.events = [...ui.app.events, { type: 'user', message: { content: [result] } }]
  })
  const shift = await detail.evaluate(async (button) => {
    const top = button.getBoundingClientRect().top
    button.click()
    await new Promise((resolve) => setTimeout(resolve, 360))
    return button.getBoundingClientRect().top - top
  })
  assert.ok(Math.abs(shift) <= 1, 'Opening an output displaced its header by ' + shift)
  await detail.click()
  await live.locator('.tool').last().locator('.preview-frame').waitFor({ state: 'detached' })

  // A reader can return to the bottom with an earlier result still open.
  // Incoming writes stay in order and never open their output automatically.
  const gaps = await live.evaluate(async (body) => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const gap = () => body.scrollHeight - body.clientHeight - body.scrollTop
    const settle = () => new Promise((resolve) => setTimeout(resolve, 350))
    async function add(id, content) {
      const name = content ? 'Write' : 'Read'
      const call = { type: 'tool_use', id, name, input: { file_path: id + '.ts', content } }
      ui.app.events = [...ui.app.events, { type: 'assistant', message: { content: [call] } }]
      await settle()
      return gap()
    }
    const closed = await add('after-close')
    const earlier = body.querySelector('.items .tool button.line')
    earlier.click()
    await settle()
    body.scrollTop = body.scrollHeight
    const resumed = await add('resumed')
    earlier.click()
    await settle()
    await add('preview', 'const n = 1\n'.repeat(10))
    if (body.querySelector('.preview-frame')) throw Error('Write opened its own preview')
    if (!body.querySelector('.items > :last-child').textContent.includes('preview.ts'))
      throw Error('Current Write missing from the tool list')
    const handoff = await add('after-write')
    return { closed, resumed, handoff }
  })
  assert.ok(
    Object.values(gaps).every((gap) => Math.abs(gap) <= 1),
    JSON.stringify(gaps),
  )
}

async function checkReportContinuation(page) {
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    const tool = (id) => ({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Read', id, input: { file_path: id + '.md' } }] },
    })
    const report = (id, timestamp, stop_reason) => [
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } },
      { type: 'assistant', timestamp, message: { content: 'Reported ' + id, stop_reason } },
    ]
    app.events = [{ type: 'user', message: { content: 'Check files' } }, tool('one'), ...report('one')]
    window.resumeTools = () => (app.events = [...app.events, tool('two')])
    window.finishTools = () => (app.events = [...app.events, ...report('two')])
    window.moreWork = () => {
      app.events = [
        { type: 'user', timestamp: '2026-12-01T10:00:00Z', message: { content: 'Another check' } },
        tool('three'),
        ...report('three', '2026-12-01T10:00:04Z'),
      ]
    }
    window.nextTool = () => (app.events = [...app.events, tool('four')])
    window.lastReport = () =>
      (app.events = [...app.events, ...report('four', '2026-12-01T10:00:10Z', 'end_turn')])
    window.confirmReport = () =>
      (app.events = [...app.events, { type: 'result', result: 'Reported four', duration_ms: 11000 }])
  })
  const summary = page.locator('.process > .summary')
  const tools = page.locator('.timeline > section > .summary')
  const report = await page.getByText('Reported one', { exact: true }).elementHandle()
  assert.equal(await summary.count(), 0)
  const first = await tools.elementHandle()
  await page.evaluate(() => window.resumeTools())
  await page.locator('.summary.live').filter({ hasText: 'Reading two.md' }).waitFor()
  assert.equal(await summary.count(), 0)
  await page.evaluate(() => window.finishTools())
  await page.getByText('Reported two', { exact: true }).waitFor()
  assert.equal(await summary.count(), 0)
  assert.equal(await tools.count(), 2)
  assert.ok(await first.evaluate((el) => el.isConnected))
  assert.ok(await report.evaluate((el) => el.isConnected))

  // A receipt with no timing information must not create a placeholder.
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.events = [...app.events, { type: 'result', result: 'Reported two' }]
  })
  assert.equal(await summary.count(), 0)
  assert.equal(await tools.count(), 2)
  assert.ok(await report.evaluate((el) => el.isConnected))

  // Dated prose is still progress until the CLI confirms a final answer.
  await page.evaluate(() => window.moreWork())
  const progress = await page.getByText('Reported three', { exact: true }).elementHandle()
  assert.equal(await summary.count(), 0)
  const earlier = await tools.elementHandle()
  await page.evaluate(() => window.nextTool())
  await page.locator('.summary.live').filter({ hasText: 'Reading four.md' }).waitFor()
  assert.equal(await summary.count(), 0)
  assert.equal(await tools.count(), 2)
  assert.ok(await earlier.evaluate((el) => el.isConnected))
  assert.ok(await progress.evaluate((el) => el.isConnected))
  await page.evaluate(() => window.lastReport())
  await summary.filter({ hasText: 'Worked for 10s' }).waitFor()
  await page
    .locator('.timeline > section:not(.process) > .summary')
    .first()
    .waitFor({ state: 'detached' })
  const disclosure = await summary.elementHandle()
  const positions = await summary.evaluate(async (button) => {
    const top = () => button.getBoundingClientRect().top
    const samples = [top()]
    window.confirmReport()
    const start = performance.now()
    do {
      await new Promise(requestAnimationFrame)
      samples.push(top())
    } while (performance.now() - start < 320)
    return samples
  })
  assert.ok(Math.max(...positions) - Math.min(...positions) < 1, JSON.stringify(positions))
  assert.ok(await disclosure.evaluate((el) => el.isConnected))
  assert.equal(await summary.innerText(), 'Worked for 11s')
  assert.equal(await page.locator('.process + article .prose').innerText(), 'Reported four')
}

function eventSender(page, embedded = false) {
  return (...events) =>
    page.evaluate(
      async (events) => {
        const { app } = (await import('/src/lib/session.svelte.ts')).ui
        for (const event of events) app.consume(event)
        // Commit the batch at the same clock instant as its progress signals.
        app.flush()
      },
      embedded ? events.map((e) => ({ ...e, parent_tool_use_id: 'agent' })) : events,
    )
}

function result(id) {
  return {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  }
}

async function checkBackgroundReport(page) {
  const job = { type: 'system', task_id: 'build', tool_use_id: 'launch', task_type: 'local_bash' }
  const send = eventSender(page)
  const say = (content) => ({ type: 'assistant', message: { content } })
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.events = []
  })
  await send(
    { type: 'user', message: { content: 'Build project' } },
    say('Starting build'),
    say([
      {
        type: 'tool_use',
        id: 'launch',
        name: 'Bash',
        input: { command: 'npm run build', run_in_background: true },
      },
    ]),
    { ...job, subtype: 'task_started', is_backgrounded: true },
    result('launch'),
    { type: 'user', priority: 'next', message: { content: 'Check warnings too' } },
  )
  const summary = page.locator('.process > .summary')
  const earlier = await page.getByText('Starting build', { exact: true }).elementHandle()
  assert.equal(await summary.count(), 0)
  await send(say('Checking warnings'))
  await page.getByText('Checking warnings', { exact: true }).waitFor()
  assert.equal(await summary.count(), 0, 'The steer acknowledgement folded a running build')
  await send(say([{ type: 'tool_use', id: 'log', name: 'Read', input: { file_path: 'build.log' } }]))
  await page.locator('.summary.live').filter({ hasText: 'Reading build.log' }).waitFor()
  assert.equal(await summary.count(), 0)
  assert.ok(await earlier.evaluate((el) => el.isConnected))
  await send(result('log'), { ...job, subtype: 'task_notification', status: 'completed' })
  assert.equal(await summary.count(), 0, 'The background receipt folded an earlier progress update')
  await send(say('Build verified'))
  await page.getByText('Build verified', { exact: true }).waitFor()
  assert.equal(await summary.count(), 0)
  await send({ type: 'result', duration_ms: 5000, result: 'Build verified' })
  await summary.filter({ hasText: 'Worked for 5s' }).waitFor()
  assert.equal(await summary.getAttribute('aria-expanded'), 'false')
  await page.locator('.summary.live').waitFor({ state: 'detached' })
}

async function checkToolMotion(header, name, mode) {
  const state = await header.locator('.glyph').evaluate((el) => {
    const icon = el.querySelector('.face:not([inert]) .tool-icon')
    return {
      name: icon?.dataset.tool,
      active: icon?.classList.contains('active'),
      coasting: icon?.classList.contains('coasting'),
      playing: icon?.getAnimations({ subtree: true }).some((a) => a.playState === 'running'),
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    }
  })
  assert.equal(state.name, name)
  assert.equal(state.active, mode === 'active', JSON.stringify(state))
  assert.equal(state.coasting, mode === 'coasting', JSON.stringify(state))
  assert.equal(state.playing, !state.reduced, JSON.stringify(state))
}

async function checkMarkLoop(mark) {
  // Decode the actual asset. Sampling screenshots can miss holds at the loop boundary.
  const frames = await mark.evaluate(async (img) => {
    await img.decode()
    const asset = await fetch(img.currentSrc)
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const svg = new DOMParser().parseFromString(await asset.text(), 'image/svg+xml')
      if (!svg.querySelector('svg') || svg.querySelector('animate'))
        throw Error('Expected a static logo')
      return null
    }
    const decoder = new ImageDecoder({ data: await asset.arrayBuffer(), type: 'image/gif' })
    try {
      await decoder.tracks.ready
      const track = decoder.tracks.selectedTrack
      if (track.repetitionCount !== Infinity) throw Error('Expected a looping GIF')
      const ctx = new OffscreenCanvas(18, 18).getContext('2d', { willReadFrequently: true })
      const steps = []
      for (let i = 0; i < track.frameCount; i++) {
        const { image } = await decoder.decode({ frameIndex: i })
        ctx.clearRect(0, 0, 18, 18)
        ctx.drawImage(image, 0, 0, 18, 18)
        const pixels = ctx.getImageData(0, 0, 18, 18).data
        let area = 0
        for (let p = 3; p < pixels.length; p += 4) area += pixels[p] / 255
        steps.push({ duration: image.duration, area })
        image.close()
      }
      return steps
    } finally {
      decoder.close()
    }
  })
  if (!frames) return
  assert.deepEqual(
    frames.map((f) => f.duration),
    Array(7).fill(140_000),
  )
  for (const [i, frame] of frames.entries()) {
    assert.ok(Math.abs(frame.area - frames.at(i - 1).area) > 5, `Repeated Claude pose at frame ${i}`)
  }
}

async function checkThinkingAfterTools(page, embedded = false) {
  const start = Date.now()
  await page.clock.install({ time: new Date(start) })
  await page.clock.pauseAt(new Date(start + 1000))
  const header = page.locator('.summary.live')
  const timer = header.locator('.command-time')
  const read = (id) => ({ type: 'tool_use', id, name: 'Read', input: { file_path: id + '.md' } })
  const stream = (type, fields) => ({ type: 'stream_event', event: { type, index: 0, ...fields } })
  const think = stream('content_block_start', { content_block: { type: 'thinking' } })
  const delta = stream('content_block_delta', { delta: { type: 'thinking_delta', estimated_tokens: 5 } })
  const stop = stream('content_block_stop')
  const send = eventSender(page, embedded)
  const mark = header.locator('.glyph .face:not([inert]) img')
  const checkQuiet = async (title, thinking = false) => {
    assert.equal((await header.locator('.label').textContent()).replace(/\s+/g, ' '), title)
    assert.equal(await mark.count(), Number(thinking))
    assert.equal(await header.locator('.face:not([inert]) .coasting').count(), Number(!thinking))
    assert.equal(await header.locator('.response-wait').innerText(), 'Waiting for a response · 10s')
    assert.match(await header.locator('.progress').getAttribute('title'), /No output for 10s/)
    assert.doesNotMatch(await header.textContent(), /No output for|\bidle\b|tool call/)
  }
  await send(
    { type: 'user', message: { content: 'Read both' } },
    { type: 'system', subtype: 'status', status: 'requesting' },
  )
  // Start between clock ticks. Run every timer, since fastForward alone can
  // mask a missed boundary by firing a pending callback at the final time.
  await page.clock.runFor(247)
  await send({ type: 'assistant', message: { content: [read('a'), read('b')] } }, result('b'))
  await page.clock.runFor(7999)
  assert.equal(await timer.count(), 0)
  // The stream clock is virtual. Pause the real, short Web Animations on
  // creation so even a slow CI machine can inspect the intermediate frames.
  const reduced = await header.evaluate((el) => {
    const animate = Element.prototype.animate
    window.stopTimerProbe = () => (Element.prototype.animate = animate)
    Element.prototype.animate = function (...args) {
      const a = animate.apply(this, args)
      // Let Svelte finish its zero-duration setup before pausing the real frames.
      if (this.closest('.command-time') && el.contains(this) && a.effect.getTiming().duration > 0)
        a.pause()
      return a
    }
    return matchMedia('(prefers-reduced-motion: reduce)').matches
  })
  async function timerFrames(change) {
    if (reduced && change === 'exit') return assert.equal(await timer.count(), 0)
    if (!reduced && change !== 'tick')
      await page.waitForFunction(
        () =>
          document
            .querySelector('.summary.live .command-time')
            ?.getAnimations({ subtree: true })
            .some((a) => a.playState === 'paused'),
        null,
        { polling: 10, timeout: 3000 },
      )
    await timer.evaluate((node, change) => {
      const animations = node.getAnimations({ subtree: true })
      if (node.querySelector('.time-out')) throw Error('Unexpected outgoing digits')
      if (node.inert !== (change === 'exit')) throw Error('Unexpected timer interaction state')
      if (matchMedia('(prefers-reduced-motion: reduce)').matches || change === 'tick') {
        if (animations.length) throw Error('Timer should be still')
        return
      }
      const digits = node.querySelector('.digits')
      const at = (progress) => {
        for (const a of animations) a.currentTime = progress * a.effect.getTiming().duration
        return {
          opacity: Number(getComputedStyle(node).opacity) * Number(getComputedStyle(digits).opacity),
          width: node.getBoundingClientRect().width,
          y: digits.getBoundingClientRect().y,
          space:
            node.nextElementSibling.getBoundingClientRect().left -
            node.previousElementSibling.getBoundingClientRect().right,
        }
      }
      const frames = [at(0), at(0.3), at(1)]
      const [a, b, c] = change === 'exit' ? frames.reverse() : frames
      if (!(
        a.width < b.width &&
        b.width < c.width &&
        a.y === b.y &&
        b.y === c.y &&
        a.space < b.space &&
        b.space < c.space
      ))
        throw Error('Timer must resize without rolling: ' + JSON.stringify([a, b, c]))
      if (change === 'resize') {
        if (a.opacity !== c.opacity) throw Error('Changing units must not fade digits')
      } else {
        if (!(a.opacity === 0 && a.opacity < b.opacity && b.opacity < c.opacity && c.opacity === 1))
          throw Error('Timer must fade on entry and exit: ' + JSON.stringify(frames))
        const gap = parseFloat(getComputedStyle(node.parentElement).columnGap)
        if (a.width || Math.abs(a.space - gap) > 0.1) throw Error('Timer left a gap: ' + a.space)
      }
      for (const animation of animations) animation.finish()
    }, change)
    if (change === 'exit') await timer.waitFor({ state: 'detached' })
  }
  await page.clock.runFor(1)
  assert.equal(await timer.innerText(), '8s')
  await timerFrames('enter')
  await page.clock.runFor(1000)
  assert.equal(await timer.innerText(), '9s')
  await timerFrames('tick')
  await page.clock.runFor(1000)
  assert.equal(await timer.innerText(), '10s')
  await timerFrames('resize')
  await page.clock.fastForward(10000)
  assert.match(await header.innerText(), /Reading a.md/)
  assert.equal(await timer.innerText(), '20s')
  assert.equal(await header.locator('.glyph img, .response-wait').count(), 0)
  await checkToolMotion(header, 'Read', 'active')
  const readIcon = await header.locator('.glyph .tool-icon').elementHandle()
  const loop = await readIcon.evaluateHandle((el) => el.getAnimations({ subtree: true })[0])
  await send(result('a'))
  await timerFrames('exit')
  await page.evaluate(() => {
    window.stopTimerProbe()
    delete window.stopTimerProbe
  })
  await checkToolMotion(header, 'Read', 'coasting')
  if (await loop.evaluate((a) => !!a)) {
    const speed = async (ms) => {
      await page.clock.runFor(ms)
      return readIcon.evaluate(async (el, loop) => {
        if (!el.isConnected || !el.getAnimations({ subtree: true }).includes(loop)) return -1
        await loop.ready
        return loop.playbackRate
      }, loop)
    }
    const rates = [
      await speed(0),
      await speed(130),
      await speed(130),
      await speed(130),
      await speed(180),
    ]
    assert.equal(rates[0], 1)
    assert.ok(rates[1] > 0.84 && rates[1] < 1, JSON.stringify(rates))
    assert.ok(rates[2] > 0.6 && rates[2] < 0.75, JSON.stringify(rates))
    assert.ok(rates[3] > 0.34 && rates[3] < 0.5, JSON.stringify(rates))
    assert.ok(Math.abs(rates[4] - 1 / 3) < 0.01, JSON.stringify(rates))
    console.log('Same animation through deceleration', rates)
  }

  // A quiet gap coasts. Even a brief thought switches immediately, without
  // replacing the caption or flashing the old icon between blocks.
  await page.clock.fastForward(4000)
  await checkToolMotion(header, 'Read', 'coasting')
  assert.match(await header.innerText(), /Read a.md/)
  const title = await header.locator('.label').elementHandle()
  // Measure the painted centre, not just the fixed-size slot. These offsets
  // are from the Read loop and the 18px Claude mark throughout the dissolve.
  const checkAlignment = async () => {
    const centres = await header.locator('.glyph').evaluate((el) => {
      const slot = el.getBoundingClientRect()
      for (const layer of el.querySelectorAll('.slot, .face')) {
        const style = getComputedStyle(layer)
        if (style.scale !== 'none' || style.transform !== 'none') throw Error('Icon was scaled')
      }
      return [...el.querySelectorAll('img, [data-tool="Read"]')].map((node) => {
        const rect = node.getBoundingClientRect()
        if (rect.width !== (node.matches('img') ? 18 : 16)) throw Error('Icon size changed')
        const centre = node.matches('img') ? 9.35 / 18 : 7.9 / 16
        return rect.left + rect.width * centre - slot.left
      })
    })
    assert.ok(centres.length && centres.every((x) => Math.abs(x - 9.35) < 0.05), String(centres))
  }
  await checkAlignment()
  await send(stream('message_start', { message: { id: 'short' } }), think, delta)
  assert.equal(await mark.count(), 1)
  await checkMarkLoop(mark)
  await checkAlignment()
  await page.clock.fastForward(500)
  assert.match(await header.innerText(), /Read a.md/)
  await send(stop, stream('message_stop'))
  assert.equal(await mark.count(), 1)
  await page.clock.fastForward(2000)
  assert.match(await header.innerText(), /Read a.md/)
  await send(stream('message_start', { message: { id: 'long' } }), think)
  assert.equal(await mark.count(), 1)
  assert.equal(await header.locator('.label').innerText(), 'Read a.md')
  assert.ok(await title.evaluate((el) => el.isConnected))
  assert.equal(await header.locator('.roll-out').count(), 0)
  // Additional thinking tokens reset silence without changing the icon.
  await send(delta)
  await page.clock.fastForward(9999)
  assert.equal(await header.locator('.label').innerText(), 'Read a.md')
  assert.equal(await header.locator('.response-wait').count(), 0)
  assert.equal(await mark.count(), 1)
  await page.clock.fastForward(1)
  await checkQuiet('Read a.md', true)
  assert.ok(await title.evaluate((el) => el.isConnected))
  await send(stop, { type: 'assistant', message: { content: [read('c')] } })
  assert.equal(await header.locator('.response-wait').count(), 0)
  assert.match(await header.innerText(), /Reading c.md/)
  assert.equal(await header.locator('.face:not([inert]) [data-tool="Read"]').count(), 1)
  await checkAlignment()
  // The stream clock is mocked, but the Web Animations outro runs in real time.
  await header.locator('.glyph img').waitFor({ state: 'detached' })
  await send(stream('message_stop'), result('c'))
  await checkToolMotion(header, 'Read', 'coasting')
  await page.clock.fastForward(9999)
  assert.match(await header.innerText(), /Read c.md/)
  await page.clock.fastForward(1)
  await checkQuiet('Read c.md')
  await send({ type: 'tool_progress', tool_use_id: 'c', elapsed_time_seconds: 13 })
  await checkQuiet('Read c.md')

  const mcp = { type: 'mcp_tool_use', id: 'docs', name: 'mcp__docs__search', input: {} }
  await send({ type: 'assistant', message: { content: [mcp] } })
  await page.clock.fastForward(14000)
  assert.equal(await timer.innerText(), '14s')
  await checkToolMotion(header, mcp.name, 'active')
  assert.equal(await header.locator('.glyph img, .response-wait').count(), 0)
  const receipt = result('docs')
  receipt.message.content[0].type = 'mcp_tool_result'
  await send(receipt)
  await timer.waitFor({ state: 'detached' })
  await checkToolMotion(header, mcp.name, 'coasting')
  await page.clock.fastForward(9999)
  assert.equal(await header.locator('.glyph img, .response-wait').count(), 0)
  await page.clock.fastForward(1)
  await checkQuiet('Used docs · search')

  const agent = { type: 'tool_use', id: 'worker', name: 'Agent', input: { description: 'Review docs' } }
  const task = { type: 'system', task_id: 'review', task_type: 'local_agent' }
  await send(
    { type: 'assistant', message: { content: [agent] } },
    { ...task, subtype: 'task_started', tool_use_id: 'worker' },
  )
  await page.clock.fastForward(17000)
  assert.equal(await timer.innerText(), '17s')
  await send({ ...task, subtype: 'task_notification', status: 'completed' })
  await checkToolMotion(header, 'Agent', 'coasting')
  await timer.waitFor({ state: 'detached' })
  assert.equal(await header.locator('.command-time, .glyph img, .response-wait').count(), 0)
  assert.equal(await header.locator('.label').innerText(), 'Delegated Review docs')
  await page.clock.fastForward(10000)
  await checkQuiet('Delegated Review docs')
  // A thought can begin just before the final receipt. Keep the running
  // tool until then, but don't lose the signal or require a second delta.
  await send({ type: 'assistant', message: { content: [read('parallel')] } }, think)
  await checkToolMotion(header, 'Read', 'active')
  await send(result('parallel'))
  assert.equal(await mark.count(), 1)
  assert.equal(await header.locator('.label').innerText(), 'Read parallel.md')
  await checkReadImages(page, send, checkQuiet)
  await send({ type: 'assistant', message: { content: 'Finished' } })
  await header.waitFor({ state: 'detached' })
}

async function checkReadImages(page, send, checkQuiet) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    const src = canvas.toDataURL('image/jpeg')
    window.imageLoads = []
    window.__TAURI_INTERNALS__ = {
      invoke: async () => new Promise((resolve) => window.imageLoads.push(() => resolve(src))),
    }
    return src.split(',')[1]
  })
  const call = (id) => ({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: 'raw.jpg' } }] },
  })
  const photo = result('photo')
  photo.message.content[0].content = [
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
  ]
  const picture = page.locator('.summary.live + .fold-body .compact img')
  // Late summaries and the quiet timer must neither restart a disk read
  // nor remove its destination before the image has decoded.
  await send(call('disk'), result('disk'))
  await send({ type: 'tool_use_summary', preceding_tool_use_ids: ['disk'], summary: 'Done' })
  await page.clock.fastForward(10000)
  await checkQuiet('Read raw.jpg')
  assert.equal(await page.evaluate(() => window.imageLoads.length), 1)
  await page.evaluate(() => window.imageLoads[0]())
  await picture.evaluate((img) => img.decode())
  assert.equal(await picture.locator('..').getAttribute('title'), 'Current file preview')

  // A new invocation of the same path can carry different bytes. Neither
  // the earlier disk read nor a later idle timer may replace the snapshot.
  await send(call('delayed'), result('delayed'))
  await send(call('photo'), photo)
  const snapshot = await picture.elementHandle()
  await snapshot.evaluate((img) => img.decode())
  assert.equal(await page.evaluate(() => window.imageLoads.length), 2)
  await page.evaluate(() => window.imageLoads[1]())
  await page.clock.fastForward(10000)
  await checkQuiet('Read raw.jpg')
  assert.ok(await snapshot.evaluate((img) => img.isConnected && img.naturalWidth > 0))
  assert.equal(await picture.locator('..').getAttribute('title'), null)
}

async function checkImageDisclosure(page, motion) {
  await page.setViewportSize({ width: 740, height: 768 })
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const canvas = document.createElement('canvas')
    canvas.width = 800
    canvas.height = 500
    const src = canvas.toDataURL()
    const image = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: src.split(',')[1] },
    }
    // The last read has a snapshot. The previous one has to load from disk.
    window.__TAURI_INTERNALS__ = {
      invoke: async () => new Promise((resolve) => (window.deliver = () => resolve(src))),
    }
    const calls = Array.from({ length: 26 }, (_, i) => ({
      type: 'tool_use',
      id: 'r' + i,
      name: 'Read',
      input: { file_path: 'sample' + i + (i < 24 ? '.ts' : '.png') },
    }))
    const results = calls.map(({ id }, i) => ({
      type: 'tool_result',
      tool_use_id: id,
      content: i === 25 ? [image] : '',
    }))
    ui.app.events = [
      { type: 'user', timestamp: '2026-12-01T10:00:00Z', message: { content: 'Check images' } },
      { type: 'assistant', message: { content: calls } },
    ]
    window.finishReads = () => {
      ui.app.events = [...ui.app.events, { type: 'user', message: { content: results } }]
    }
  })
  const header = page.locator('.summary.live')
  const body = page.locator('.summary.live + .fold-body')
  const trace = async (locator, action) => {
    const heights = await locator.evaluate(async (node, action) => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      const frames = [node.offsetHeight]
      if (action === 'arrival') window.finishReads()
      else if (action === 'toggle') node.previousElementSibling.click()
      else if (action === 'summary') node.querySelector('.summary').click()
      else if (action === 'image') window.deliver()
      else if (action === 'report') {
        ui.app.events = [
          ...ui.app.events,
          {
            type: 'assistant',
            timestamp: '2026-12-01T10:00:04Z',
            message: { content: 'Done', stop_reason: 'end_turn' },
          },
        ]
      }
      const start = performance.now()
      do {
        await new Promise(requestAnimationFrame)
        if (action === 'report') {
          // Measuring the whole timeline misses a report painted above
          // its outgoing tools or a bottom edge that bounces at teardown.
          const answer = node.querySelector(':scope > article:not(.user)')
          frames.push(answer.getBoundingClientRect().top - node.getBoundingClientRect().top)
        } else frames.push(node.offsetHeight)
      } while (performance.now() - start < 360)
      return frames
    }, action)
    const [lo, hi] = [heights[0], heights.at(-1)].sort((a, b) => a - b)
    assert.ok(hi - lo > 100, JSON.stringify(heights))
    if (action === 'report') {
      assert.ok(
        heights.every((h, i) => i < 2 || h <= heights[i - 1] + 1),
        JSON.stringify(heights),
      )
    }
    // A slide to the empty image's 12px margin followed by an instant
    // jump to its natural height is not an animated preview.
    const inset = action === 'arrival' ? (hi - lo) * 0.1 : 1
    const steps = new Set(heights.filter((h) => h > lo + inset && h < hi - inset))
    assert.ok(motion === 'reduce' ? !steps.size : steps.size >= 2, JSON.stringify(heights))
  }
  await trace(page.locator('.timeline > section:has(> .summary.live)'), 'arrival')
  await body.locator('.compact img').waitFor()
  await checkToolMotion(header, 'Image', 'coasting')
  await trace(body, 'toggle')
  assert.ok(await body.evaluate((el) => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1))
  assert.equal(await body.locator('.preview-frame').count(), 0)
  assert.equal(await body.locator('.items .tool').count(), 26)
  assert.equal(await body.locator('.tool-icon[data-tool="Read"]').count(), 24)
  assert.equal(await body.locator('.tool-icon[data-tool="Image"]').count(), 2)
  const snapshot = body.locator('.items .tool').last()
  await snapshot.locator('button.line').click()
  await snapshot.locator('img').waitFor()
  assert.equal(await body.locator('.preview-frame').count(), 1)
  assert.equal(await body.locator('img').count(), 1)
  await snapshot.locator('button.line').click()
  await snapshot.locator('.preview-frame').waitFor({ state: 'detached' })
  const detail = body.locator('.items .tool').filter({ hasText: 'sample24.png' })
  await detail.locator('button.line').click()
  await page.waitForFunction(() => !!window.deliver)
  await detail.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  await trace(detail, 'image')
  // An open detail must not hold the enclosing list in place as it closes.
  await trace(body, 'toggle')
  assert.equal(await header.getAttribute('aria-expanded'), 'false')
  await body.locator('.compact img').waitFor()

  // Even an expanded, scrollable tool list should contract on end_turn.
  // The final duration must not replay the transition.
  await trace(body, 'toggle')
  await trace(page.locator('.timeline'), 'report')
  const summary = page.locator('.process > .summary')
  assert.equal(await summary.innerText(), 'Worked for 4s')
  const old = await summary.elementHandle()
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    ui.app.events = [...ui.app.events, { type: 'result', duration_ms: 5000, result: 'Done' }]
  })
  assert.equal(await summary.innerText(), 'Worked for 5s')
  assert.ok(await old.evaluate((el) => el.isConnected && !el.parentElement.getAnimations().length))
  assert.equal(await summary.getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('.timeline > section').count(), 1)
  assert.equal(await page.locator('.fold-body').count(), 0)
  await trace(page.locator('.process'), 'summary')
  assert.equal(await summary.getAttribute('aria-expanded'), 'true')
  await trace(page.locator('.process'), 'summary')
}
