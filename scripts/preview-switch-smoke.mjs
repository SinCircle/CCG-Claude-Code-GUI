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
            props: { get events() { return ui.app.events }, busy: true, lang: 'en' },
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
  for (const expanded of [false, true])
    for (const reducedMotion of ['no-preference', 'reduce']) {
      const page = await browser.newPage({ reducedMotion, viewport: { width: 740, height: 640 } })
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
      if (expanded) {
        await page.locator('.summary.live').click()
        await page.locator('.preview-frame .changes:not(.compact)').waitFor()
      }
      await page.waitForFunction(() => {
        const frame = document.querySelector('.preview-frame')
        return frame?.offsetHeight > 100 && !frame.getAnimations({ subtree: true }).length
      })
      if (expanded) {
        const gap = await page
          .locator('.fold-body')
          .evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
        assert.ok(gap <= 1, 'A mounted file preview must also open at the newest tools: ' + gap)
      }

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
        expanded,
        frames: samples.length,
        start,
        end,
        intermediate: intermediate.size,
      })
      if (expanded) {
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
            { type: 'result', result: 'Done' },
            { type: 'user', message: { content: 'Read again' } },
            { type: 'assistant', message: { content: reads } },
          ]
        })
        await page.locator('.preview-frame').waitFor({ state: 'detached' })
        await page.locator('.process > .summary').waitFor()
        await page.keyboard.press('Control+o')
        const live = page.locator('.summary.live + .fold-body')
        await live.waitFor()
        await page.waitForFunction(() =>
          [...document.querySelectorAll('.fold-body')].every((el) => !el.getAnimations().length),
        )
        assert.equal(await page.locator('.process-body').evaluate((el) => el.scrollTop), 0)
        const start = await live.evaluate((el) => {
          const initial = el.scrollTop
          el.scrollTop = 60
          return { initial, max: el.scrollHeight - el.clientHeight }
        })
        assert.ok(start.initial > 0 && Math.abs(start.max - start.initial) <= 1, JSON.stringify(start))
        await page.evaluate(async () => {
          const { ui } = await import('/src/lib/session.svelte.ts')
          const item = { type: 'tool_use', id: 'more', name: 'Read', input: { file_path: 'more.ts' } }
          ui.app.events = [...ui.app.events, { type: 'assistant', message: { content: [item] } }]
        })
        await live.locator('.tool').nth(24).waitFor({ state: 'attached' })
        assert.equal(await live.evaluate((el) => el.scrollTop), 60)
        const header = page.locator('.summary.live')
        await header.click()
        await live.waitFor({ state: 'detached' })
        const reopened = await header.evaluate(async (button) => {
          button.click()
          await new Promise(requestAnimationFrame)
          return button.nextElementSibling.scrollTop
        })
        assert.ok(reopened > start.initial, 'Reopening should start at the newest rows on frame one')
        assert.deepEqual(errors, [])
      }
      await page.close()
    }
} finally {
  await browser?.close()
  await server?.close()
  if (dirname(cacheDir) === root) await rm(cacheDir, { recursive: true, force: true })
}
