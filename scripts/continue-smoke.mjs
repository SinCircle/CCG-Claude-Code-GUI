// Real desktop bridge and installed Claude Code against the isolated loopback model.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot, cwd }) => {
  writeFileSync(join(cwd, 'resume.md'), 'One tool call after Continue.')
  const input = page.locator('.composer textarea')
  const action = page.locator('.bar button.send')
  const resume = page.locator('.bar button.send.continue')
  const users = page.locator('.thread article.user .prompt')
  const stopped = page.locator('.thread .notice').filter({ hasText: /已中断|Interrupted/ })
  const process = page.locator('.thread .process > .summary')
  const ready = () => page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  async function reopen(marker) {
    await page.reload()
    await ready()
    await page.keyboard.press('Control+k')
    await page.locator('.history .session .main').filter({ hasText: marker }).first().click()
    await users.first().waitFor()
    await ready()
  }
  for (const restart of [false, true]) {
    if (restart) {
      await page.keyboard.press('Control+n')
      // The previous toolbar can still be ready while the new chat mounts.
      await users.first().waitFor({ state: 'detached' })
    }
    await ready()
    assert.equal(await resume.count(), 0)
    const marker = 'CCG_CONTINUE_TEST_' + (restart ? 'saved' : 'live')
    await input.fill(marker)
    await input.press('Enter')
    await page
      .locator('.thread .prose')
      .filter({ hasText: 'CCG partial reply' })
      .first()
      .waitFor({ timeout: 25000 })
    await action.click()
    await resume.waitFor()
    await stopped.waitFor()
    assert.equal(await process.count(), 0)
    console.log(marker, 'stopped')
    if (restart) {
      await reopen(marker)
      await resume.waitFor()
    }
    await input.fill('A different request')
    await resume.waitFor({ state: 'detached' })
    assert.equal(await action.isEnabled(), true)
    await input.fill('')
    await resume.waitFor()
    if (!restart) await screenshot('continue/stopped')
    assert.equal(await users.count(), 1)
    await resume.click()
    await page
      .locator('.thread .prose')
      .filter({ hasText: 'CCG resumed successfully' })
      .first()
      .waitFor({ timeout: 25000 })
    await page.locator('.thread .status').waitFor({ state: 'hidden' })
    for (const replay of [false, true]) {
      if (replay) await reopen(marker)
      await process.waitFor({ timeout: 8000 })
      assert.equal(await process.getAttribute('aria-expanded'), 'false')
      await stopped.waitFor({ state: 'detached' })
      assert.equal(await users.count(), 1)
      assert.equal((await users.first().innerText()).trim(), marker)
      assert.equal(await input.inputValue(), '')
      assert.equal(await resume.count(), 0)
      assert.equal(await action.isDisabled(), true)
      const visible = await page.locator('.thread').innerText()
      assert.match(visible, /CCG resumed successfully/)
      assert.doesNotMatch(
        visible,
        /CCG partial reply|Continue from where you left off|NON-USER SOURCE|No response requested/,
      )
      await process.click()
      await page
        .locator('.thread .process-body .notice')
        .filter({ hasText: /已中断|Interrupted/ })
        .waitFor()
      if (restart) await page.locator('.thread .process-body .status-line.fold-toggle').waitFor()
      assert.doesNotMatch(
        await page.locator('.thread .process-body').innerText(),
        /No response requested/,
      )
      assert.equal(await users.count(), 1)
      await process.click()
      await stopped.waitFor({ state: 'detached' })
    }
    console.log(marker, 'completed and reopened, one prompt and one expandable process')
  }
})
