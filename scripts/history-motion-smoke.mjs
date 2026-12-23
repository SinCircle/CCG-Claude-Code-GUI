// Windows: node scripts/history-motion-smoke.mjs [path-to-ccg.exe]
import assert from 'node:assert/strict'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page }) => {
  const sidebar = page.locator('.history')
  const first = sidebar.locator('.project').first()
  const folder = first.locator('.folder')
  const create = first.locator('.create')
  const toggle = () => page.keyboard.press('Control+h')
  const outside = () => page.mouse.move(650, 24)
  const clickFolder = async () => {
    await folder.click()
    await outside()
  }
  async function showProjects() {
    // All but one project in the stock fixture are older than three days.
    const more = sidebar.locator('[data-older=projects]')
    if ((await more.getAttribute('aria-expanded')) === 'false') await more.click()
    await sidebar.locator('.project').nth(1).waitFor()
    await outside()
    await page.waitForTimeout(360)
  }

  // Observe actual movement of the panel edge or the next project. Neither
  // opacity alone nor a transition declaration guarantees in-between frames.
  async function trace(action, panel = false) {
    const sample = await page.evaluateHandle((panel) => {
      const positions = []
      let frame
      function measure() {
        const nav = document.querySelector('.history')
        const box = (panel ? nav : nav?.querySelectorAll('.project')[1])?.getBoundingClientRect()
        const value = panel ? Math.max(0, box?.right ?? 0) : box?.top
        if (value != null && positions.at(-1) !== Math.round(value)) positions.push(Math.round(value))
        frame = requestAnimationFrame(measure)
      }
      measure()
      return () => {
        cancelAnimationFrame(frame)
        return positions
      }
    }, panel)
    try {
      await action()
      await page.waitForTimeout(360)
      return await sample.evaluate((finish) => finish())
    } finally {
      await sample.dispose()
    }
  }

  function check(frames, growing, instant = false) {
    const start = frames[0],
      end = frames.at(-1)
    const between = frames.filter((n) => n > Math.min(start, end) && n < Math.max(start, end))
    assert.ok(growing ? end > start : start > end, JSON.stringify(frames))
    assert.equal(between.length === 0, instant, JSON.stringify(frames))
  }
  const iconVisible = () =>
    create.evaluate((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
  async function checkVisible() {
    await page.waitForFunction(
      () => getComputedStyle(document.querySelector('.project .create')).opacity === '1',
    )
    assert.ok(await iconVisible())
  }

  await page.setViewportSize({ width: 1024, height: 800 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await outside()
  check(await trace(toggle, true), true)
  await showProjects()

  for (const expanded of [false, true]) {
    await folder.hover()
    await checkVisible()
    check(await trace(clickFolder), expanded)
    assert.equal(await folder.getAttribute('aria-expanded'), String(expanded))
    assert.equal(await iconVisible(), false, 'Mouse focus left a new-chat button visible')
    await folder.focus()
    await page.keyboard.press('Tab')
    await first.locator('.create:focus-visible').waitFor()
    await checkVisible()
  }
  const reverse = await trace(async () => {
    await folder.click()
    await page.waitForTimeout(55)
    await clickFolder()
  })
  assert.ok(Math.min(...reverse) < reverse[0], JSON.stringify(reverse))
  assert.equal(reverse.at(-1), reverse[0])
  assert.equal(await folder.getAttribute('aria-expanded'), 'true')
  assert.equal(await iconVisible(), false)
  check(await trace(toggle, true), false)

  // Measure both edges. A translation can look smooth while the width snaps.
  const motion = await page.evaluate(async () => {
    const feed = document.querySelector('.surface > .scroll')
    const column = feed.querySelector('.content')
    const dock = feed.closest('.surface').querySelector('.dock')
    const toggle = document.querySelector('header .side-button')
    const sample = document.createElement('p')
    sample.textContent = 'Read the latest message without losing the end of the conversation. '.repeat(
      100,
    )
    column.append(sample)
    const frame = () => new Promise(requestAnimationFrame)
    await frame()
    await frame()
    feed.scrollTop = feed.scrollHeight
    const result = []
    for (const opening of [true, false]) {
      const widths = [[], []]
      let extra = 0
      const measure = () => {
        widths[0].push(Math.round(column.getBoundingClientRect().width))
        widths[1].push(Math.round(dock.getBoundingClientRect().width))
        extra = Math.max(
          extra,
          feed.scrollWidth - feed.clientWidth,
          feed.offsetHeight - feed.clientHeight,
          Math.abs(feed.scrollLeft),
        )
      }
      measure()
      toggle.click()
      const start = performance.now()
      // A cold WebView can spend part of the sampling window loading
      // the panel. Don't reverse it while the first slide is still playing.
      const settled = () => {
        const panel = document.querySelector('aside')
        return opening ? panel && !panel.getAnimations().some((a) => a.playState === 'running') : !panel
      }
      do {
        await frame()
        measure()
        if (performance.now() - start >= 1500) throw new Error('Panel motion did not settle')
      } while (performance.now() - start < 360 || !settled())
      if (toggle.getAttribute('aria-expanded') !== String(opening))
        throw new Error('Panel did not toggle')
      result.push({
        opening,
        widths,
        extra,
        gap: feed.scrollHeight - feed.clientHeight - feed.scrollTop,
      })
    }
    sample.remove()
    return result
  })
  for (const { opening, widths, extra, gap } of motion) {
    for (const samples of widths) check(samples, !opening)
    assert.ok(extra <= 1, 'Horizontal overflow during panel motion: ' + extra)
    assert.ok(Math.abs(gap) <= 1, 'Lost bottom position during reflow: ' + gap)
  }

  await page.emulateMedia({ reducedMotion: 'reduce' })
  check(await trace(toggle, true), true, true)
  await showProjects()
  for (const expanded of [false, true]) check(await trace(clickFolder), expanded, true)
  check(await trace(toggle, true), false, true)
  console.log('History panel, project disclosure, reversal, new-chat focus and reduced motion passed.')
})
