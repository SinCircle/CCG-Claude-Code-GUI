// Use WebView2's real paste handler without reading or changing the OS clipboard.
import assert from 'node:assert/strict'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot }) => {
  const input = page.locator('.composer textarea')
  const files = page.locator('.composer .previews .file[data-image]')
  const marks = page.locator('.composer .mirror mark[data-image]')
  const user = page.locator('.thread article.user')
  const prompt = user.locator('.prompt')
  const photos = user.locator('.images [data-image]')
  const links = prompt.locator('.mention[data-image]')
  const compact = (text) => text.replace(/\s+/g, '')
  const full = '请对比@图1和@图2的构图。'
  const reduced = '请对比和@图1的构图。'
  const widths = [192, 216]
  async function zoom(card) {
    const viewer = page.locator('dialog.image-viewer[open]')
    await card.locator('button.thumb').click()
    const img = viewer.locator('img')
    await img.waitFor()
    await img.evaluate((el) => el.decode())
    const box = await img.boundingBox()
    assert.ok(box.width > (await card.boundingBox()).width)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, -400)
    await viewer.locator('img.large').waitFor()
    assert.ok((await img.boundingBox()).width > box.width * 1.5)
    const left = (await img.boundingBox()).x
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 42, box.y + box.height / 2 + 30, { steps: 4 })
    await page.mouse.up()
    assert.ok((await img.boundingBox()).x > left + 25)
    await page.keyboard.press('0')
    await viewer.locator('img.large').waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
  }

  async function pasteBefore(before, width, count) {
    await input.focus()
    const at = (await input.inputValue()).indexOf(before)
    assert.ok(at > 0)
    await input.evaluate(
      async (el, { at, width }) => {
        el.setSelectionRange(at, at)
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = 144
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = width < 200 ? '#e6c3ab' : '#b5cfd4'
        ctx.fillRect(0, 0, width, 144)
        ctx.fillStyle = '#fff4dd'
        ctx.beginPath()
        ctx.arc(width < 200 ? 65 : 137, 66, 33, 0, 2 * Math.PI)
        ctx.fill()
        const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        const clipboardData = new DataTransfer()
        // Clipboard images often have the same name. Identify them by their pixels.
        clipboardData.items.add(new File([png], 'image.png', { type: 'image/png' }))
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
      },
      { at, width },
    )
    await marks.nth(count - 1).waitFor()
    await files.nth(count - 1).waitFor()
  }

  async function checkImages(cards, references, expected) {
    const ids = expected.map((_, i) => String(i + 1))
    const numbers = (items) => items.evaluateAll((nodes) => nodes.map((el) => el.dataset.image))
    assert.deepEqual(await numbers(cards), ids)
    assert.deepEqual(await numbers(references), ids)
    assert.deepEqual(
      (await cards.locator('.number').allInnerTexts()).map((s) => s.replace(/\D/g, '')),
      ids,
    )
    const sizes = await cards.locator('img').evaluateAll(async (images) => {
      await Promise.all(images.map((img) => img.decode()))
      return images.map((img) => img.naturalWidth)
    })
    assert.deepEqual(sizes, expected)
  }

  const showsRemove = (file) =>
    file.evaluate(
      (el) =>
        !!el
          .querySelector('button.remove')
          ?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
    )
  await input.waitFor()
  await page.keyboard.press('Control+,')
  await page.getByText('简体中文', { exact: true }).click()
  await page.keyboard.press('Escape')
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.mouse.move(2, 2)
  await input.fill('请对比和的构图。')
  await pasteBefore('和', widths[0], 1)
  await pasteBefore('的构图', widths[1], 2)
  assert.equal(compact(await input.inputValue()), full)
  await checkImages(files, marks, widths)
  assert.ok((await files.first().locator('img').boundingBox()).height > 44)
  await screenshot('image-mentions')
  assert.equal(await showsRemove(files.first()), false)
  await zoom(files.first())
  await files.first().hover()
  await screenshot('image-mentions-hover')
  assert.equal(await showsRemove(files.first()), true)
  assert.equal(await showsRemove(files.last()), false)
  await files.first().locator('button.remove').click()
  await files.nth(1).waitFor({ state: 'detached' })
  assert.equal(compact(await input.inputValue()), reduced)
  await checkImages(files, marks, [widths[1]])

  // Inserting before the remaining photo must renumber it without swapping the files.
  await page.mouse.move(2, 2)
  await pasteBefore('和', widths[0], 2)
  await checkImages(files, marks, widths)
  assert.equal(compact(await input.inputValue()), full)
  await input.press('Enter')
  await page
    .locator('.thread .prose')
    .filter({ hasText: 'Local test passed' })
    .waitFor({ timeout: 25000 })
  await photos.nth(1).waitFor()
  assert.equal(compact(await prompt.innerText()), full)
  await checkImages(photos, links, widths)
  assert.equal(await files.count(), 0)
  await screenshot('image-mentions-sent')
  await zoom(photos.last())

  await prompt.hover()
  await user.locator('button.edit-message').click()
  await marks.nth(1).waitFor()
  assert.equal(compact(await input.inputValue()), full)
  await checkImages(files, marks, widths)
  await page.locator('.composer button.cancel-edit').click()
  await photos.nth(1).waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(await files.count(), 0)
  await checkImages(photos, links, widths)
})
