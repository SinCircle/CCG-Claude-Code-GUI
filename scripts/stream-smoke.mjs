// Windows: check live output with a loopback model, never grant the mock Write.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot, cwd }) => {
  const input = page.locator('.composer textarea')
  const ready = () => page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  const thread = page.locator('.thread')
  const reporting = thread.locator('.status').filter({ hasText: /Reporting|正在汇报/ })
  const bottomSpace = () =>
    thread.evaluate((el) => {
      // The trailing space moves between the thread and its parent. Measure
      // the actual pinned reply against the visible edge above the composer.
      const viewport = el.closest('.scroll')
      if (viewport.scrollHeight <= viewport.clientHeight) throw Error('Test needs a scrolling reply')
      const last = Array.from(el.querySelectorAll('.prose')).at(-1)
      return viewport.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom
    })
  async function send(text) {
    await ready()
    await input.fill(text)
    await input.press('Enter')
  }
  const ranges = () =>
    page.evaluate(() =>
      Array.from(CSS.highlights.values()).flatMap((h) =>
        Array.from(h, (r) => {
          const p = r.startContainer.parentElement
          return { inside: !!p?.closest('.thread .prose'), length: r.endOffset - r.startOffset }
        }),
      ),
    )
  await input.waitFor()
  await ready()
  await page.keyboard.press('Control+,')
  await page.getByText('English', { exact: true }).click()
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 720, height: 480 })
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion })
    await send('CCG_STABLE_STREAM_TEST')
    await reporting.waitFor()
    await thread.locator('.prose p').filter({ hasText: '在保留已完成段落' }).waitFor()
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.thread')?.closest('.scroll')
      return viewport && viewport.scrollHeight > viewport.clientHeight
    })
    assert.ok(await reporting.isVisible())
    const space = await bottomSpace()
    const data = []
    for (let n = 0; n < 10; n++) {
      data.push(...(await ranges()))
      await page.waitForTimeout(33)
    }
    assert.equal(await thread.locator('.time-divider').count(), 1)
    if (reducedMotion === 'reduce') assert.equal(data.length, 0)
    else {
      assert.ok(
        data.some((r) => r.length > 0),
        'No animated ranges',
      )
      assert.ok(
        data.every((r) => r.inside),
        'An effect leaked outside the reply',
      )
      await screenshot('stream-reporting')
    }
    console.log(reducedMotion, data.length, 'sampled highlight ranges')
    await thread
      .getByText(/流式输出已完成/)
      .last()
      .waitFor()
    await reporting.waitFor({ state: 'hidden' })
    await page.waitForTimeout(500)
    assert.deepEqual(await ranges(), [])
    const after = await bottomSpace()
    console.log(reducedMotion, 'Reply bottom gap', space, 'to', after)
    assert.ok(Math.abs(after - space) < 1, 'Reply shifted as status cleared: ' + space + ' to ' + after)
    await page.keyboard.press('Control+n')
    await page.locator('.center').waitFor()
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 620, height: 640 })
  const previewFrames = await page.evaluateHandle(() => {
    const state = { frames: [], stopped: false }
    const sample = () => {
      if (state.stopped) return
      const node = document.querySelector('.thread .fold-body > .preview-frame')
      if (node) {
        const body = node.parentElement
        state.frames.push({
          height: Math.min(node.offsetHeight, body.offsetHeight),
          opacity: Number(getComputedStyle(node).opacity) * Number(getComputedStyle(body).opacity),
          scale: new DOMMatrix(getComputedStyle(node).transform).d,
        })
      }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    return state
  })
  await send('CCG_PREVIEW_TEST')
  const head = thread.locator('.summary.live')
  const file = thread.locator('.summary.live .filename')
  await file.waitFor()
  assert.equal(await file.innerText(), 'project-preview.ts')
  assert.equal(await file.getAttribute('title'), join(cwd, 'project-preview.ts'))
  await head
    .locator('.line-count')
    .filter({ hasText: /more lines/ })
    .waitFor()
  assert.equal((await thread.innerText()).split('project-preview.ts').length, 2)
  assert.equal(await reporting.count(), 0)
  assert.deepEqual(await ranges(), [])
  const progress = thread.locator('.summary.live .progress')
  assert.ok(await progress.evaluate((el) => el.scrollWidth <= el.clientWidth), 'Truncated write status')
  await screenshot('stream-preview')
  await thread.locator('.summary.live').first().click()
  const write = thread.locator('.items .tool-row').filter({ hasText: 'project-preview.ts' })
  await write.waitFor()
  assert.equal(await thread.locator('.preview-frame').count(), 0)
  assert.equal(await file.innerText(), 'project-preview.ts')
  assert.match(await head.locator('.label').innerText(), /Writing\s*project-preview\.ts/)
  assert.equal(await write.locator('[data-tool="Write"]').count(), 1)
  await screenshot('stream-preview-open')
  await head.click()
  await thread.locator('.changes.compact').waitFor()
  await input.press('Escape')
  await thread.locator('.preview-frame').waitFor({ state: 'detached' })
  const samples = await previewFrames.evaluate((state) => {
    state.stopped = true
    return state.frames
  })
  await previewFrames.dispose()
  const full = samples.findIndex((s) => s.opacity >= 0.999)
  const between = (s) => s.height > 0 && s.opacity > 0.03 && s.opacity < 0.97
  const entering = samples.slice(0, full).filter(between)
  const leaving = samples.slice(full).filter(between)
  console.log('Preview frames', entering.length, 'in,', leaving.length, 'out')
  assert.ok(full > 0 && entering.length >= 2 && leaving.length >= 2)
  assert.ok(entering[0].height < entering.at(-1).height && leaving[0].height > leaving.at(-1).height)
  assert.ok(
    samples.every((s) => s.scale === 1),
    'Preview must not stretch the text',
  )
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await page.setViewportSize({ width: 502, height: 660 })
  await send('CCG_LATE_DESTINATION_TEST')
  await thread.locator('.changes.compact').waitFor()
  assert.equal((await head.locator('.label').innerText()).trim(), '')
  assert.equal(await file.count(), 0)
  await file.filter({ hasText: 'late-destination.ts' }).waitFor({ timeout: 3000 })
  assert.equal(await file.getAttribute('title'), join(cwd, 'late-destination.ts'))
  // Measure the available filename space once the empty caption has grown.
  await head.locator('.roll-window').evaluate(async (slot) => {
    await Promise.all(slot.getAnimations().map((animation) => animation.finished))
  })
  const size = await head.evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    overflow: el.scrollWidth - el.clientWidth,
    file: el.querySelector('.filename').clientWidth,
    text: el.innerText,
  }))
  await head.locator('.line-count').filter({ hasText: '4093' }).waitFor({ timeout: 1000 })
  console.log('Late destination', size)
  assert.ok(size.height <= 23 && size.overflow <= 1 && size.file > 60)
  await screenshot('stream-preview-late')
  await input.press('Escape')
})
