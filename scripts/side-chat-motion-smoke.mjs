// Replay complete side-question replies in headless Edge, without the CLI or a native window.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/side-chat-vite-cache',
  server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
  logLevel: 'error',
  plugins: [
    {
      name: 'side-chat-fixture',
      enforce: 'pre',
      load(id) {
        if (!id.endsWith('/src/main.ts')) return
        return `
          import { mount } from 'svelte'
          import './theme.css'
          import { ui } from './lib/session.svelte.ts'
          import SidePanel from './lib/SidePanel.svelte'
          const root = document.getElementById('app')
          root.style.display = 'flex'
          window.workspace = ui.app
          mount(SidePanel, { target: root })
        `
      },
    },
  ],
})
let browser
try {
  await server.listen()
  const url = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-gpu'] })
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const page = await browser.newPage({ reducedMotion, viewport: { width: 1024, height: 640 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()))
    await page.goto(url)
    await page.waitForFunction(() => !!window.workspace)
    const samples = await page.evaluate(async () => {
      const app = window.workspace
      const all = (selector) => [...document.querySelectorAll('.side-chat ' + selector)]
      const deadline = performance.now() + 15000
      const next = () => {
        if (performance.now() > deadline) throw new Error('Side question fixture did not settle')
        return new Promise(requestAnimationFrame)
      }
      const measure = async (selector) => {
        while (!all(selector).length) await next()
        const start = performance.now()
        const frames = []
        do {
          const log = all('.log')[0]
          const status = all('.running')[0]
          const questions = all('.question')
          const answers = all('.answer')
          const latest = questions.at(-1)
          const incoming = answers.at(-1)
          const text = incoming.querySelector('.prose').textContent.trim()
          const opacity = (el) => Number(getComputedStyle(el).opacity)
          const reporting = status?.classList.contains('reporting')
          frames.push({
            questions: questions.length,
            question: opacity(latest),
            old: opacity(questions[0]) === 1 && opacity(answers[0]) === 1,
            waiting: status && opacity(status),
            reporting: !!reporting && /Reporting|正在汇报/.test(status.textContent),
            below:
              reporting && status.getBoundingClientRect().top >= incoming.getBoundingClientRect().bottom,
            answer: opacity(incoming),
            text,
            busy: log.ariaBusy === 'true',
            elapsed: performance.now() - start,
            blur: getComputedStyle(incoming).filter,
            ink: CSS.highlights.size,
            bottom: log.scrollHeight - log.clientHeight - log.scrollTop,
            height: log.scrollHeight,
            width: log.scrollWidth - log.clientWidth,
          })
          await next()
        } while (performance.now() - start < 380 || frames.at(-1).busy || frames.at(-1).ink)
        return frames
      }
      app.sideHistory = [{ question: 'Earlier', response: 'Previous answer' }]
      app.sidePending = 'Same question'
      app.side = 'question'
      const first = await measure('.running')
      async function reply(response) {
        const original = all('.question').at(-1)
        app.sideHistory = [...app.sideHistory, { question: app.sidePending, response }]
        app.sidePending = ''
        const frames = await measure('.reply:last-child .answer')
        return { same: original === all('.question').at(-1), frames }
      }
      const short = await reply('你好👩🏽‍💻，这是新的 **Markdown** 回答，主对话仍然继续。')
      app.sidePending = 'Same question'
      const second = await measure('.running')
      const long = await reply('长答案和代码内容。\n\n'.repeat(80))
      const log = all('.log')[0]
      app.sidePending = 'Another question'
      await next()
      const full = '这是完整的回答。'.repeat(100)
      app.sideHistory = [...app.sideHistory, { question: app.sidePending, response: full }]
      app.sidePending = ''
      await next()
      log.scrollTop = 50
      await new Promise((resolve) => setTimeout(resolve, 230))
      const during = log.scrollTop
      app.side = 'status'
      await next()
      app.side = 'question'
      await next()
      const reading = log.scrollTop
      const complete = all('.answer .prose').at(-1).textContent.trim() === full
      app.side = ''
      while (document.querySelector('.side-chat')) await next()
      app.side = 'question'
      const reopened = await measure('.answer')
      return { first, short, second, long, reopened, reading, during, complete, full }
    })
    const moving = reducedMotion !== 'reduce'
    const fading = (frames, key) => frames.filter((f) => f[key] > 0 && f[key] < 1).length
    const { first, second, short, long, reopened } = samples
    for (const [index, frames] of [first, second].entries()) {
      assert.ok(frames.every((f) => f.old && f.questions === index + 2))
      // Sent questions appear immediately, just like main chat messages.
      assert.ok(frames.every((frame) => frame.question === 1))
      assert.equal(fading(frames, 'waiting') >= 2, moving)
      assert.ok(frames.every((f) => !f.reporting))
    }
    for (const reply of [short, long]) {
      const { frames } = reply
      assert.ok(reply.same && frames.every((f) => f.old && f.question === 1))
      assert.equal(fading(frames, 'answer') >= 2, moving)
      assert.equal(
        frames.some((f) => f.blur.startsWith('blur(')),
        moving,
      )
      assert.equal(frames.at(-1).waiting, undefined)
      assert.equal(frames.at(-1).answer, 1)
      assert.equal(frames.at(-1).blur, 'none')
      assert.equal(frames.at(-1).ink, 0)
      assert.ok(frames.every((f) => f.width === 0 && f.bottom <= 1))
      assert.equal(new Set(frames.map((f) => f.text)).size > 3, moving)
      assert.equal(frames[0].text !== frames.at(-1).text, moving)
      assert.equal(
        frames.some((f) => f.busy),
        moving,
      )
      assert.equal(frames.at(-1).busy, false)
      assert.ok(frames.every((f) => !f.busy || (f.reporting && f.below)))
      assert.equal(
        frames.some((f) => f.reporting),
        moving,
      )
      assert.ok(frames.at(-1).elapsed < 3600)
    }
    assert.equal(
      short.frames.some((f) => f.ink > 0),
      moving,
    )
    assert.equal(short.frames.at(-1).text, '你好👩🏽‍💻，这是新的 Markdown 回答，主对话仍然继续。')
    assert.ok(short.frames.every((f) => !f.text.includes('👩') || f.text.includes('👩🏽‍💻')))
    assert.equal(long.frames.at(-1).text.split('长答案和代码内容。').length, 81)
    const lengths = [...new Set(long.frames.map((f) => f.text.length))]
    const steps = lengths.slice(1, -1).map((n, i) => n - lengths[i])
    assert.equal(new Set(steps).size > 1, moving)
    assert.equal(new Set(long.frames.map((f) => f.height)).size > 2, moving)
    assert.equal(samples.during, 50)
    assert.equal(samples.reading, 50)
    assert.ok(samples.complete && reopened.every((f) => f.text === samples.full && !f.busy))
    assert.ok(
      reopened.every((f) => f.old && f.question === 1 && f.answer === 1 && f.ink === 0 && !f.reporting),
    )
    assert.ok(reopened.at(-1).bottom <= 1)
    assert.deepEqual(errors, [])
    console.log(reducedMotion, {
      question: fading(first, 'question'),
      waiting: fading(first, 'waiting'),
      short: fading(short.frames, 'answer'),
      long: fading(long.frames, 'answer'),
      chunks: lengths.length,
    })
    await page.close()
  }
} finally {
  await browser?.close()
  await server.close()
}
