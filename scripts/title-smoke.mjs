// Real Claude Code, isolated project and loopback model. Only the title
// schema returns a title. No custom-title record is seeded by this test.
import assert from 'node:assert/strict'
import { desktopSmoke } from './desktop-smoke.mjs'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

await desktopSmoke(async ({ page, screenshot, cwd }) => {
  const input = page.locator('.composer textarea')
  const history = page.locator('.history')
  const caption = page.locator('header .caption')
  const active = history.locator('.session.active .main .ellipsis')
  const ready = () => page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  const named = '优化 Markdown 渲染'
  const prompt = '请帮忙检查 Markdown 长文加载速度。CCG_TITLE_TEST'
  await input.waitFor()
  await ready()
  await page.keyboard.press('Control+,')
  await page.getByText('English', { exact: true }).click()
  await page.keyboard.press('Escape')
  await ready()
  await page.keyboard.press('Control+h')
  await history.waitFor()
  await input.fill(prompt)
  assert.equal(await history.getByText(prompt).count(), 0)
  await input.press('Enter')
  await active.filter({ hasText: prompt }).waitFor()
  assert.equal(await caption.innerText(), prompt)
  const original = await active.elementHandle()
  await screenshot('title-first')
  await active.filter({ hasText: named }).waitFor({ timeout: 15000 })
  assert.ok(await original.evaluate((el) => el.isConnected))
  assert.equal(await caption.innerText(), named)
  assert.equal(await caption.getAttribute('title'), named)
  assert.ok(
    await caption.evaluate(
      (el) =>
        el.hasAttribute('data-tauri-drag-region') &&
        el.tabIndex < 0 &&
        !el.closest('button, a, [role="button"]'),
    ),
  )
  await page.locator('.thread .prose').filter({ hasText: 'Local test passed' }).waitFor()
  await screenshot('title-generated')
  await page.keyboard.press('F5')
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await page.locator('.recent-item').filter({ hasText: named }).waitFor()
  await history.getByText(named, { exact: true }).click()
  await ready()
  assert.equal(await active.innerText(), named)
  assert.equal(await caption.innerText(), named)
  assert.equal(await page.locator('.thread article.user').count(), 1)
  await page.keyboard.press('Control+h')
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await ready()
  writeFileSync(join(cwd, 'report.md'), 'Report for the local UI test')
  const readTitle = 'CCG_READ_IDLE_TEST Check the summary and references in report.md'
  await input.fill(readTitle)
  await input.press('Enter')
  const live = page.locator('.summary.live')
  const label = live.locator('.label')
  await label.filter({ hasText: 'Read report.md' }).waitFor()
  await live.click()
  const trace = live.locator('.tool-icon.coasting .trace')
  await trace.waitFor({ state: 'attached' })
  const detail = page.locator('.tool-row .tool-icon:not(.active)')
  await detail.waitFor()
  assert.equal(await detail.evaluate((el) => el.getAnimations({ subtree: true }).length), 0)
  await live.locator('.response-wait').waitFor({ timeout: 15000 })
  assert.ok(
    await trace.evaluate((el) => {
      const loops = el.getAnimations()
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return !loops.length
      return loops.length && loops.every((a) => Math.abs(a.playbackRate - 1 / 3) < 0.01)
    }),
  )
  for (const width of [1000, 570, 502]) {
    await page.setViewportSize({ width, height: 690 })
    assert.equal(await caption.getAttribute('title'), readTitle)
    if (width === 502) {
      assert.ok(
        await caption.evaluate(
          (el) =>
            el.scrollWidth > el.clientWidth &&
            el.scrollLeft === 0 &&
            getComputedStyle(el).textOverflow === 'ellipsis',
        ),
      )
    }
    await screenshot('read-status-' + width)
    const metrics = await live.evaluate((el) => {
      const progress = el.querySelector('.progress')
      return {
        text: progress.innerText,
        clip: progress.scrollWidth - progress.clientWidth,
        height: el.getBoundingClientRect().height,
        overflow: el.scrollWidth - el.clientWidth,
      }
    })
    console.log(width, metrics)
    assert.ok(metrics.clip <= 1 && metrics.overflow <= 1 && metrics.height < 26)
    assert.doesNotMatch(metrics.text, /No output for|idle/)

    assert.equal(await label.innerText(), 'Read report.md')
    // Exercise the wide token and elapsed labels from a long run
    // without modifying the live Svelte component or waiting several minutes.
    const bounds = await live.evaluate((el) => {
      const sample = el.cloneNode(true)
      sample.style.visibility = 'hidden'
      sample.querySelector('.label').textContent = 'Read report-with-a-long-file-name-and-details.md'
      sample.querySelector('.metrics').textContent = '13.6k tokens · 3m 53s ·'
      el.after(sample)
      const progress = sample.querySelector('.progress')
      const result = {
        clip: progress.scrollWidth - progress.clientWidth,
        overflow: sample.scrollWidth - sample.clientWidth,
        label: sample.querySelector('.label').clientWidth,
        height: sample.getBoundingClientRect().height,
      }
      sample.remove()
      return result
    })
    assert.ok(
      bounds.clip <= 1 && bounds.overflow <= 1 && bounds.label > 60 && bounds.height < 26,
      JSON.stringify({ width, bounds }),
    )
  }
  await page.getByText('Report checked.', { exact: true }).waitFor()
  assert.equal(await page.locator('.thread .tool-icon.active').count(), 0)
})
