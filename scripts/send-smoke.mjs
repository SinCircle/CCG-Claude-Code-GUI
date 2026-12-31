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
    const app = window.workspace
    app.consume({ type: 'command_lifecycle', command_uuid: app.checkpoints.at(-1).id, state: 'started' })
    window.workspace.send = () => new Promise((resolve) => (window.finishSend = resolve))
  })
  await send('Delayed receipt')
  await page.waitForFunction(() => !!window.finishSend)
  await editor.fill('Already typing')
  await page.evaluate(() => window.finishSend())
  await received('Delayed receipt')
  assert.equal(await editor.inputValue(), 'Already typing')
  const bubble = rows.locator('.prompt').filter({ hasText: 'Delayed receipt' })
  const bounds = await bubble.boundingBox()
  async function receiptStyle(state) {
    await page.evaluate((state) => {
      const app = window.workspace
      app.consume({ type: 'command_lifecycle', command_uuid: app.checkpoints.at(-1).id, state })
    }, state)
    return bubble.evaluate(async (node) => {
      const transitions = node
        .getAnimations()
        .filter((a) => a.effect.getTiming().iterations !== Infinity)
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
  const handoff = await bubble.evaluate(async (node) => {
    const app = window.workspace
    const status = document.querySelector('.thread .timeline > .status')
    const article = node.closest('article')
    const pulse = node.getAnimations().find((a) => a.effect.getTiming().iterations === Infinity)
    pulse.pause()
    pulse.currentTime = 860
    const read = () => ({
      opacity: Number(getComputedStyle(node).opacity),
      y: node.getBoundingClientRect().top,
      line: status.getBoundingClientRect().top,
    })
    const from = read()
    app.consume({ type: 'command_lifecycle', command_uuid: app.checkpoints.at(-1).id, state: 'started' })
    await new Promise(requestAnimationFrame)
    const moving = [article, node, status].map((el) =>
      el.getAnimations().find((a) => !(a instanceof CSSTransition || a instanceof CSSAnimation)),
    )
    if (!moving.every(Boolean)) throw Error('Incomplete steer handoff')
    const sample = (t) => {
      for (const a of moving) {
        a.pause()
        a.currentTime = t * a.effect.getTiming().duration
      }
      return read()
    }
    const frames = [from, sample(0), sample(0.3), sample(1)]
    for (const a of moving) a.finish()
    return frames
  })
  const [from, start, middle, end] = handoff
  for (const prop of ['opacity', 'y', 'line']) {
    assert.ok(Math.abs(start[prop] - from[prop]) < 0.02, JSON.stringify(handoff))
    assert.ok((middle[prop] - start[prop]) * (end[prop] - middle[prop]) > 0, JSON.stringify(handoff))
  }
  assert.equal(end.opacity, 1)
  await bubble.evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((a) => a.finished))
  })
  assert.equal(await bubble.evaluate((node) => getComputedStyle(node).boxShadow), 'none')
  const accepted = await bubble.boundingBox()
  // The standalone status moves below this input when Claude starts it.
  assert.deepEqual(
    [accepted.x, accepted.width, accepted.height],
    [bounds.x, bounds.width, bounds.height],
  )
  assert.ok(await bubble.evaluate((el) => el.closest('article').nextElementSibling.matches('.status')))
  await page.evaluate(() => {
    window.workspace.send = async () => {
      throw Error('Rejected')
    }
  })
  await send('Recover this draft')
  await page.waitForFunction(() => window.workspace.error)
  assert.equal(await editor.inputValue(), 'Recover this draft')
  assert.equal(await rows.count(), 4)

  // The CLI can continue the same tool group after accepting a steer into
  // its queue. Only "started" establishes a boundary in the transcript.
  const firstAdjustment = 'First adjustment with enough text to wrap in a narrow chat pane'
  await page.evaluate(async (text) => {
    const app = window.workspace
    app.send = async () => {}
    window.command = (id) =>
      app.consume({
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id, name: 'Bash', input: { command: 'echo ok', description: id } },
          ],
        },
      })
    window.finish = (id) =>
      app.consume({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
      })
    window.receipt = (offset, state) =>
      app.consume({
        type: 'command_lifecycle',
        command_uuid: app.checkpoints.at(offset).id,
        state,
      })
    window.command('Initial check')
    window.finish('Initial check')
    await app.turn({ text, files: [] }, true)
    window.receipt(-1, 'queued')
    window.command('Check more files')
    await app.turn({ text: 'Second adjustment', files: [] }, true)
    window.receipt(-1, 'queued')
  }, firstAdjustment)
  const live = page.locator('.timeline .summary.live')
  const waiting = page.locator('.timeline .prompt[aria-busy=true]')
  await live.filter({ hasText: 'Check more files' }).waitFor()
  assert.equal(await page.locator('.timeline .summary').count(), 1)
  assert.deepEqual(await waiting.allInnerTexts(), [firstAdjustment, 'Second adjustment'])
  const insert = page.locator('.timeline [data-waiting] .insert')
  assert.equal(await insert.count(), 2)
  await page.mouse.move(8, 8)
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('.insert').parentElement).opacity === '0',
  )
  async function settleSlide(prompt) {
    await prompt.evaluate((node) =>
      Promise.all(
        node
          .getAnimations()
          .filter((a) => a instanceof CSSTransition)
          .map((a) => a.finished),
      ),
    )
    return prompt.boundingBox()
  }
  for (const width of [1050, 410, 720]) {
    await page.setViewportSize({ width, height: 740 })
    const index = width === 410 ? 0 : 1
    const prompt = waiting.nth(index)
    const button = insert.nth(index)
    const before = await prompt.boundingBox()
    await prompt.hover()
    const shifted = await settleSlide(prompt)
    await button.hover()
    const geometry = await button.evaluate((button) => {
      const box = button.getBoundingClientRect()
      const bubble = button.closest('article').querySelector('.prompt').getBoundingClientRect()
      const copy = button.nextElementSibling.getBoundingClientRect()
      return {
        gap: box.left - bubble.right,
        end: Math.max(box.right, copy.right),
        horizontal: copy.left >= box.right && copy.top === box.top,
        slot: copy.left - box.left,
        visible: getComputedStyle(button.parentElement).opacity === '1',
      }
    })
    assert.ok(
      geometry.gap >= 0 &&
        geometry.gap <= 8 &&
        geometry.end <= width &&
        geometry.horizontal &&
        geometry.visible,
      JSON.stringify(geometry),
    )
    assert.deepEqual(shifted, { ...before, x: before.x - geometry.slot })
    await page.mouse.move(8, 8)
    assert.deepEqual(await settleSlide(prompt), before)
  }
  await page.setViewportSize({ width: 1050, height: 740 })
  // Both buttons must remain reachable without a mouse or a motion delay.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const rest = await waiting.last().boundingBox()
  await insert.last().focus()
  await page.keyboard.press('Tab')
  const copy = page.locator('.timeline [data-waiting] [data-copy]').last()
  assert.equal(await copy.evaluate((el) => el.matches(':focus-visible')), true)
  const shifted = await waiting.last().boundingBox()
  assert.ok(shifted.x < rest.x)
  await page.keyboard.press('Shift+Tab')
  assert.equal(await insert.last().evaluate((el) => el.matches(':focus-visible')), true)
  assert.deepEqual(await waiting.last().boundingBox(), shifted)
  await editor.focus()
  assert.deepEqual(await waiting.last().boundingBox(), rest)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const retained = await waiting.evaluateAll((nodes) => {
    window.steerNodes = nodes
    return nodes[0].closest('article').previousElementSibling.matches('section:has(.summary.live)')
  })
  assert.ok(retained)
  await page.evaluate(() => {
    window.finish('Check more files')
    window.receipt(-2, 'started')
    window.command('Apply first adjustment')
  })
  await live.filter({ hasText: 'Apply first adjustment' }).waitFor()
  assert.deepEqual(await waiting.allInnerTexts(), ['Second adjustment'])
  assert.ok(
    await live.evaluate((node) => {
      const [first, second] = window.steerNodes
      return (
        node.parentElement.previousElementSibling === first.closest('article') &&
        node.parentElement.nextElementSibling === second.closest('article')
      )
    }),
  )
  await page.evaluate(() => {
    window.finish('Apply first adjustment')
    window.receipt(-1, 'started')
    window.command('Apply second adjustment')
  })
  await live.filter({ hasText: 'Apply second adjustment' }).waitFor()
  assert.equal(await waiting.count(), 0)
  assert.equal(await insert.count(), 0)
  assert.ok(await page.evaluate(() => window.steerNodes.every((node) => node.isConnected)))
  assert.equal(await editor.inputValue(), 'Recover this draft')

  // A model name should only ellipsize when no usable spacer remains.
  await page.evaluate(() => {
    const app = window.workspace
    app.actualModel = 'deepseek-v4.1-flash (Command Gateway)'
    app.actualEffort = 'xhigh'
    app.permission = 'bypassPermissions'
  })
  const bar = page.locator('.composer .bar')
  await bar.locator('.effort').waitFor()
  for (const width of [680, 540, 420, 350]) {
    await page.locator('.composer').evaluate((node, width) => (node.style.width = width + 'px'), width)
    const layout = await bar.evaluate((el) => {
      const label = el.querySelector('.model .ellipsis')
      const spacer = el.querySelector('.spacer')
      const overflow = (node) => node.scrollWidth > node.clientWidth + 1
      return {
        truncated: overflow(label),
        unused: spacer.clientWidth,
        overflow: [el, el.querySelector('.model'), el.querySelector('.effort')].some(overflow),
      }
    })
    assert.equal(layout.overflow, false)
    if (width === 680) assert.equal(layout.truncated, false)
    if (layout.truncated) assert.equal(layout.unused, 0)
  }
  await page.locator('.composer').evaluate((node) => node.style.removeProperty('width'))

  await page.evaluate(() => {
    const app = window.workspace
    app.caps = { ...app.caps, capabilities: ['side_question_message_v1'] }
    app.control = () => new Promise(() => {})
    app.side = 'question'
  })
  await send('Follow up', page.locator('.side-chat textarea'))
  await received('Follow up')
  assert.deepEqual(errors, [])
  console.log('Sends, edits, attachments, toolbar widths, queued steers and receipt recovery passed')
} finally {
  await browser?.close()
  await server.close()
}
