// Windows · node scripts/send-smoke.mjs
// Exercise local send receipts in headless Edge. No CLI, desktop windows or network.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/send-vite-cache',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 1050, height: 740 },
    reducedMotion: 'no-preference',
  })
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.goto(base)
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const app = (window.workspace = ui.app)
    app.historyOpen = false
    app.view = 'chat'
    app.status = 'ready'
    app.send = async () => {}

    // At the first paint both the row and its text must already be visible.
    window.receipts = []
    const seen = new WeakSet()
    new MutationObserver(() => {
      for (const row of document.querySelectorAll('.timeline article.user, .side-chat .question')) {
        if (seen.has(row)) continue
        seen.add(row)
        requestAnimationFrame(() => {
          if (!row.isConnected) return
          const bubble = row.querySelector('.prompt') ?? row
          const ready = [row, bubble].every((node) => {
            const style = getComputedStyle(node)
            return (
              style.opacity === '1' &&
              style.transform === 'none' &&
              style.translate === 'none' &&
              !node.getAnimations().length
            )
          })
          window.receipts.push({ text: bubble.innerText, ready })
        })
      }
    }).observe(document.body, { childList: true, subtree: true })
  })

  const editor = page.locator('.composer textarea')
  const rows = page.locator('.timeline article.user')
  async function send(text, field = editor) {
    await field.fill(text)
    await field.press('Enter')
  }
  async function received(text) {
    await page.waitForFunction((s) => window.receipts.some((r) => r.text.startsWith(s)), text)
    assert.ok(
      await page.evaluate((s) => window.receipts.find((r) => r.text.startsWith(s)).ready, text),
      text,
    )
  }
  async function revise(original, replacement) {
    await page.locator('.timeline .status').waitFor({ state: 'detached' })
    await rows.last().locator('.prompt').hover()
    await rows.last().getByRole('button', { name: 'Edit message' }).click()
    assert.equal(await editor.inputValue(), original)
    await page.locator('.surface .welcome').waitFor({ state: 'detached' })
    // Keep the bridge receipt pending across paints, including the empty
    // transcript that follows a rewind of the very first user message.
    const retained = await page.evaluateHandle(() => {
      window.workspace.send = () => new Promise((resolve) => (window.finishEdit = resolve))
      return [...document.querySelectorAll('.composer textarea, .timeline, .timeline > article')]
    })
    await send(replacement)
    await page.waitForFunction(() => !!window.finishEdit)
    await page.evaluate(async (nodes) => {
      for (let i = 0; i < 4; i++) {
        await new Promise(requestAnimationFrame)
        if (document.querySelector('.surface .welcome')) throw Error('Welcome during resend')
        if (nodes.some((node) => !node.isConnected)) throw Error('Remounted chat during resend')
      }
      window.finishEdit()
      delete window.finishEdit
      window.workspace.send = async () => {}
    }, retained)
    await received(replacement)
    assert.ok(await retained.evaluate((nodes) => nodes.every((n) => n.isConnected)))
    await retained.dispose()
    assert.ok(await editor.evaluate((node) => node === document.activeElement))
  }
  await send('First question')
  await received('First question')
  await page.evaluate(() => {
    const app = window.workspace
    app.consume({ type: 'result', subtype: 'success', user_message_uuids: [app.checkpoints[0].id] })
    app.control = async () => ({ rewound: true })
  })
  await revise('First question', 'Edited question')
  assert.equal(await rows.count(), 1)
  await page.evaluate(() => {
    const app = window.workspace
    app.consume({
      type: 'result',
      subtype: 'success',
      result: 'Retained reply',
      user_message_uuids: [app.checkpoints[0].id],
    })
  })
  await send('Another question')
  await received('Another question')
  await page.evaluate(() => {
    const app = window.workspace
    app.consume({ type: 'result', subtype: 'success', user_message_uuids: [app.checkpoints.at(-1).id] })
  })
  await revise('Another question', 'Another edit')
  assert.equal(await rows.count(), 2)
  await page.evaluate(() => {
    const app = window.workspace
    app.note('A lengthy answer.\n'.repeat(100))
    const image = document.createElement('canvas')
    image.width = 128
    image.height = 80
    app.draft.files = [{ name: 'test.png', data: image.toDataURL() }]
  })
  await send('With an attachment [Image #1]')
  await received('With an attachment')
  await rows.last().locator('img').first().waitFor()
  await page.locator('.surface.fadedTop').waitFor()
  const fade = await page.locator('.surface.fadedTop').evaluate((pane) => {
    const scroll = pane.querySelector('.scroll')
    const edge = getComputedStyle(pane, '::before')
    return [getComputedStyle(scroll).maskImage, parseFloat(edge.height), edge.pointerEvents]
  })
  assert.deepEqual(fade, ['none', 44, 'none'])

  await page.evaluate(() => {
    window.workspace.send = () => new Promise((resolve) => (window.finishSend = resolve))
  })
  await send('Delayed receipt')
  await page.waitForFunction(() => !!window.finishSend)
  await editor.fill('Already typing')
  await page.evaluate(() => window.finishSend())
  await received('Delayed receipt')
  assert.equal(await editor.inputValue(), 'Already typing')
  const bubble = rows.last().locator('.prompt')
  const bounds = await bubble.boundingBox()
  async function receiptStyle(state) {
    await page.evaluate((state) => {
      const app = window.workspace
      app.consume({ type: 'command_lifecycle', command_uuid: app.checkpoints.at(-1).id, state })
    }, state)
    return bubble.evaluate(async (node) => {
      const transitions = node.getAnimations().filter((a) => a instanceof CSSTransition)
      await Promise.all(transitions.map((a) => a.finished))
      const { opacity, boxShadow } = getComputedStyle(node)
      return { opacity: Number(opacity), boxShadow, animations: node.getAnimations().length }
    })
  }
  const queued = await receiptStyle('queued')
  assert.ok(queued.opacity > 0 && queued.opacity < 1)
  assert.match(queued.boxShadow, /inset/)
  assert.equal(queued.animations, 1)
  assert.equal(await rows.last().innerText(), 'Delayed receipt')
  assert.equal(await rows.last().getByRole('status').count(), 0)
  assert.deepEqual(await bubble.boundingBox(), bounds)
  // Seek through a full breath instead of relying on the browser's frame rate.
  const samples = await bubble.evaluate((node) => {
    const [pulse] = node.getAnimations()
    const { duration, iterations } = pulse.effect.getTiming()
    if (iterations !== Infinity || pulse.playState !== 'running') throw Error('No queued pulse')
    pulse.pause()
    const rect = JSON.stringify(node.getBoundingClientRect())
    return Array.from({ length: 9 }, (_, i) => {
      pulse.currentTime = (duration * i) / 4
      if (JSON.stringify(node.getBoundingClientRect()) !== rect) throw Error('Queued bubble moved')
      return Number(getComputedStyle(node).opacity)
    })
  })
  const [high, , , , low] = samples
  assert.ok(high < 1 && low > 0 && high - low > 0.1)
  samples.forEach((value, i) => {
    const expected = low + ((high - low) * (1 + Math.cos((i * Math.PI) / 4))) / 2
    assert.ok(Math.abs(value - expected) < 0.02, 'Uneven queued pulse: ' + samples)
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const reduced = await receiptStyle('queued')
  assert.equal(reduced.animations, 0)
  assert.ok(reduced.opacity > 0 && reduced.opacity < 1)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  assert.equal((await receiptStyle('queued')).animations, 1)
  assert.deepEqual(await receiptStyle('started'), { opacity: 1, boxShadow: 'none', animations: 0 })
  assert.deepEqual(await bubble.boundingBox(), bounds)
  await page.evaluate(() => {
    window.workspace.send = async () => {
      throw Error('Rejected')
    }
  })
  await send('Recover this draft')
  await page.waitForFunction(() => window.workspace.error)
  assert.equal(await editor.inputValue(), 'Recover this draft')
  assert.equal(await rows.count(), 4)

  await page.evaluate(() => {
    const app = window.workspace
    app.caps = { ...app.caps, capabilities: ['side_question_message_v1'] }
    app.control = () => new Promise(() => {})
    app.side = 'question'
  })
  await send('Follow up', page.locator('.side-chat textarea'))
  await received('Follow up')
  assert.deepEqual(errors, [])
  console.log('Instant sends, edits, attachments, overflow, queued pulse and receipt recovery passed')
} finally {
  await browser?.close()
  await server.close()
}
