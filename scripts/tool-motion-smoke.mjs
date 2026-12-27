// node scripts/tool-motion-smoke.mjs [path-to-ccg.exe]
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot }) => {
  const input = page.locator('.composer textarea')
  const timeline = page.locator('.thread .timeline')
  const live = timeline.locator('button.summary.live')
  const first = '检查项目构建结果'
  const second = '核对自动化测试结果'
  await input.waitFor()
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+,')
  await page.getByText('简体中文', { exact: true }).click()
  await page.keyboard.press('Escape')
  await page.mouse.move(2, 2)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await input.fill('帮我核对一下项目构建和测试结果。')

  // Arm before Enter. Waiting for the first complete label misses transient
  // placeholders and streamed JSON prefixes painted before that label.
  const trace = await page.evaluateHandle(
    ([first, second]) => {
      const state = { frames: [], titles: [], blank: 0, ready: false, done: false, error: '' }
      let header
      let settled = 0
      function sample(time) {
        const status = document.querySelector('.thread .timeline .status')?.innerText ?? ''
        if (/running (?:a )?command|正在运行命令/i.test(status)) {
          state.error = 'Generic command status: ' + status
          state.done = true
          return
        }
        const liveRows = document.querySelectorAll('.thread .timeline button.summary.live')
        header ??= liveRows[0]
        if (!header) return requestAnimationFrame(sample)
        const slot = header.querySelector('.roll-window')
        const incoming = slot?.querySelector('.roll-in')
        const label = header.querySelector('.label')
        const text = label?.innerText.trim() ?? ''
        const out = header.querySelector('.roll-out')
        if (!header.isConnected || liveRows[0] !== header || liveRows.length !== 1) {
          state.error = 'Live summary disappeared, duplicated or changed identity'
        } else if (!header.querySelector('.tool-icon[data-tool="Bash"]')) {
          state.error = 'Missing Bash icon during command handoff'
        } else if (!text && !state.titles.length && !out) {
          // The first tool name can arrive before any complete description.
          state.blank++
        } else if (!incoming || (text !== first && text !== second)) {
          state.error = 'Unexpected live Bash caption: ' + JSON.stringify(text)
        } else if (
          out &&
          (!out.matches('[aria-hidden="true"]') || header.querySelectorAll('.roll-out').length !== 1)
        ) {
          state.error = 'Outgoing text must have a single aria-hidden layer'
        } else if (out && (out.dataset.label !== first || text !== second)) {
          // Generated content is painted even though it is absent from textContent.
          state.error =
            'Unexpected outgoing/incoming captions: ' + JSON.stringify([out.dataset.label, text])
        } else {
          if (state.titles.at(-1) !== text) state.titles.push(text)
          const box = header.getBoundingClientRect()
          const bounds = slot.getBoundingClientRect()
          const progress = header.querySelector('.progress')?.getBoundingClientRect()
          const layer = (el) => ({
            y: el.getBoundingClientRect().top - bounds.top,
            alpha: Number(getComputedStyle(el).opacity),
          })
          if (text === second && header.textContent.includes(first))
            state.error = 'Stale command in textContent'
          const frame = {
            time,
            text,
            active: !!header.querySelector('.tool-icon.active'),
            moving: header
              .querySelector('.glyph')
              .getAnimations({ subtree: true })
              .some((animation) => animation.playState === 'running'),
            height: box.height,
            slot: bounds.height,
            resizing: slot.getAnimations().length > 0,
            fading: getComputedStyle(slot).maskImage.includes('linear-gradient'),
            clipping: getComputedStyle(label).textOverflow === 'clip',
            x: (progress?.left ?? bounds.right) - box.left,
            incoming: layer(incoming),
            outgoing: out && layer(out),
          }
          state.frames.push(frame)
          if (out && !state.duration)
            state.duration = incoming.getAnimations()[0]?.effect.getTiming().duration
          if (out && frame.incoming.alpha > 0.25) state.ready = true
          // The width can continue settling after the vertical roll.
          if (text === second && !out && !frame.resizing) settled ||= time
          else settled = 0
        }
        if (state.error || (settled && time - settled >= 100)) state.done = true
        else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
      return state
    },
    [first, second],
  )

  await input.press('Enter')
  await page.waitForFunction((s) => s.ready || s.done, trace, { timeout: 20000 })
  // desktopSmoke's normal screenshot helper waits almost a full animation.
  await page.screenshot({ path: '.qa/tool-motion.png', scale: 'device' })
  await page.waitForFunction((s) => s.done, trace)
  const { frames, titles, blank, error, duration } = await trace.jsonValue()
  await trace.dispose()
  assert.equal(error, '')
  assert.deepEqual(
    titles,
    [first, second],
    'Expected a single direct switch between complete Bash captions',
  )
  const start = frames.findLast((f) => f.text === first && !f.outgoing)
  const end = frames.at(-1)
  const rolling = frames.filter((frame) => frame.outgoing)
  assert.ok(start, 'Missing stable first label')
  for (const title of [first, second])
    assert.ok(
      frames.some((f) => f.text === title && f.active),
      'Missing active command: ' + title,
    )
  // The mock waits for the first receipt before delaying the second call.
  const firstActive = frames.findIndex((f) => f.text === first && f.active)
  assert.ok(
    frames.slice(firstActive + 1).some((f) => f.text === first && !f.active && !f.moving),
    'The first command must rest between calls',
  )
  const resizing = frames.filter((f) => f.time >= start.time && f.resizing)
  assert.equal(end.text, second)
  assert.ok(rolling.length >= 2, 'Missing intermediate frames with overlapping labels')
  assert.ok(
    rolling.every((f) => f.fading),
    'Missing gradient at the row edges',
  )
  assert.ok(!end.fading && !end.clipping, 'Motion styles leaked into the settled row')
  assert.ok(
    resizing.every((f) => f.clipping),
    'Ellipsis flashed during resize',
  )
  const a = rolling[0]
  const b = rolling.at(-1)
  const range = (x, y) => x.toFixed(2) + ' → ' + y.toFixed(2)
  const report = {
    titles,
    initialBlankFrames: blank,
    frames: rolling.length,
    duration,
    observedMs: Math.round(b.time - a.time),
    height: start.height,
    incomingY: range(a.incoming.y, end.incoming.y),
    incomingOpacity: range(a.incoming.alpha, end.incoming.alpha),
    outgoingY: range(a.outgoing.y, b.outgoing.y),
    outgoingOpacity: range(a.outgoing.alpha, b.outgoing.alpha),
    widthFrames: resizing.length,
    progressX: range(start.x, end.x),
  }
  console.log('Bash handoff', report)
  writeFileSync('.qa/tool-motion.json', JSON.stringify(report, null, 2))
  assert.ok(
    frames.every(
      (f) => f.height < 26 && f.slot <= f.height + 1 && Math.abs(f.height - start.height) < 1,
    ),
  )
  assert.ok(
    a.incoming.y > end.incoming.y + 1 && b.outgoing.y < a.outgoing.y - 1,
    'Both labels must rise',
  )
  assert.ok(
    a.incoming.alpha + 0.15 < end.incoming.alpha && end.incoming.alpha >= 0.99,
    'Missing fade-in',
  )
  assert.ok(b.outgoing.alpha + 0.15 < a.outgoing.alpha, 'Missing fade-out')
  if (Math.abs(end.x - start.x) > 2) {
    const [low, high] = [Math.min(start.x, end.x), Math.max(start.x, end.x)]
    assert.ok(
      resizing.some((f) => f.x > low + 0.5 && f.x < high - 0.5),
      'Progress jumped horizontally',
    )
  }

  await timeline.getByText('项目构建成功，自动化测试也全部通过。').waitFor({ timeout: 20000 })
  const summary = timeline.locator(':scope > .process > .summary')
  await summary.waitFor()
  assert.equal(await summary.getAttribute('aria-expanded'), 'false')
  // The live CLI timestamps this turn, including two real one-second shell calls.
  assert.match(await summary.locator('.label').innerText(), /^用时\s*[1-9]\d*(?:小时|分|秒)/)
  await live.waitFor({ state: 'detached' })
  await timeline.locator('.status').waitFor({ state: 'detached' })
  assert.equal(await timeline.locator('.summary').count(), 1)
  assert.equal(await timeline.locator('.roll-out, .tool-icon.active, .progress, .status').count(), 0)
  await screenshot('tool-motion-complete')
  await summary.click()
  const body = timeline.locator('.process-body')
  const tools = body.locator(':scope > .tool')
  await tools.nth(1).waitFor()
  assert.equal(await tools.count(), 2)
  assert.equal(await tools.locator('button.line [data-tool="Bash"]').count(), 2)
  assert.equal(await body.locator('.summary').count(), 0)
  await summary.click()
  await body.waitFor({ state: 'hidden' })
  assert.equal(await summary.getAttribute('aria-expanded'), 'false')
})
