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
  const full = '请对比 \u2007\u2007image-1 和 \u2007\u2007image-2 的构图。'
  const reduced = '请对比和 \u2007\u2007image-1 的构图。'
  // Exercise both sides of the thumbnail limits with a panorama and a tall capture.
  const sizes = [
    [1152, 144],
    [128, 640],
  ]
  async function zoom(card) {
    const viewer = page.locator('dialog.image-viewer[open]')
    await card.locator('button.thumb').click()
    const img = viewer.locator('img')
    await img.waitFor()
    await img.evaluate(async (el) => {
      await el.decode()
      await Promise.allSettled(el.getAnimations().map((a) => a.finished))
    })
    const box = await img.boundingBox()
    const wide = box.width > box.height
    const dimension = wide ? 'width' : 'height'
    const axis = wide ? 'x' : 'y'
    assert.ok(box[dimension] > (await card.boundingBox())[dimension])
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, -400)
    await viewer.locator('img.large').waitFor()
    assert.ok((await img.boundingBox())[dimension] > box[dimension] * 1.5)
    const start = (await img.boundingBox())[axis]
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 42, box.y + box.height / 2 + 30, { steps: 4 })
    await page.mouse.up()
    assert.ok((await img.boundingBox())[axis] > start + 25)
    await page.keyboard.press('0')
    await viewer.locator('img.large').waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
  }

  async function pasteBefore(before, [width, height], count) {
    await input.focus()
    const at = (await input.inputValue()).indexOf(before)
    assert.ok(at > 0)
    await input.evaluate(
      async (el, { at, width, height }) => {
        el.setSelectionRange(at, at)
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = width > height ? '#e6c3ab' : '#b5cfd4'
        ctx.fillRect(0, 0, width, height)
        ctx.fillStyle = '#fff4dd'
        // Edge markers should be visible at both ends of the long axis.
        const side = Math.min(width, height)
        for (const offset of [side / 2, Math.max(width, height) - side / 2]) {
          ctx.beginPath()
          ctx.arc(
            width > height ? offset : width / 2,
            height > width ? offset : height / 2,
            side / 4,
            0,
            2 * Math.PI,
          )
          ctx.fill()
        }
        const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        const clipboardData = new DataTransfer()
        // Clipboard images often have the same name. Identify them by their pixels.
        clipboardData.items.add(new File([png], 'image.png', { type: 'image/png' }))
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
      },
      { at, width, height },
    )
    await marks.nth(count - 1).waitFor()
    await files.nth(count - 1).waitFor()
  }

  async function checkImages(cards, references, expected) {
    const ids = expected.map((_, i) => String(i + 1))
    const numbers = (items) => items.evaluateAll((nodes) => nodes.map((el) => el.dataset.image))
    assert.deepEqual(await numbers(cards), ids)
    assert.deepEqual(await numbers(references), ids)
    assert.equal(await references.locator('.reference-icon svg').count(), ids.length)
    assert.deepEqual(
      (await cards.locator('.number').allInnerTexts()).map((s) => s.replace(/\D/g, '')),
      ids,
    )
    assert.ok(
      await references.evaluateAll((nodes) => {
        // WebView2 rounds a 1px border to physical pixels at fractional scaling.
        const ruler = document.createElement('span')
        ruler.style.cssText = 'position:absolute;border-bottom:1px solid transparent'
        document.body.append(ruler)
        const onePixel = getComputedStyle(ruler).borderBottomWidth
        ruler.remove()
        return nodes.every((el) => {
          const style = getComputedStyle(el.querySelector('.reference-label'))
          return (
            el.classList.contains('file-link') &&
            style.borderBottomStyle === 'solid' &&
            style.borderBottomWidth === onePixel
          )
        })
      }),
    )
    assert.ok(
      await cards.evaluateAll((nodes) =>
        nodes.every((el) => {
          const card = el.getBoundingClientRect()
          const number = el.querySelector('.number').getBoundingClientRect()
          const remove = el.querySelector('.remove')?.getBoundingClientRect()
          return (
            Math.abs(number.left + number.width / 2 - (card.right - 4)) < 1 &&
            Math.abs(number.top + number.height / 2 - (card.top + 4)) < 1 &&
            number.top >= el.parentElement.getBoundingClientRect().top - 1 &&
            (!el.nextElementSibling ||
              number.right <= el.nextElementSibling.getBoundingClientRect().left) &&
            (!remove ||
              (remove.x === number.x &&
                remove.y === number.y &&
                remove.width === number.width &&
                remove.height === number.height))
          )
        }),
      ),
    )
    const displayed = await cards.locator('img').evaluateAll(async (images) => {
      await Promise.all(images.map((img) => img.decode()))
      return images.map((img) => {
        const style = getComputedStyle(img)
        const frame = img.closest('.thumb').getBoundingClientRect()
        const box = img.getBoundingClientRect()
        return {
          size: [img.naturalWidth, img.naturalHeight],
          fit: style.objectFit,
          position: style.objectPosition,
          fillsFrame: ['left', 'right', 'top', 'bottom'].every(
            (edge) => Math.abs(box[edge] - frame[edge]) < 1,
          ),
          fitsStrip: frame.width <= img.closest('.previews, .images').clientWidth + 1,
        }
      })
    })
    assert.deepEqual(
      displayed.map((item) => item.size),
      expected,
    )
    for (const item of displayed) {
      assert.equal(item.fit, 'contain', 'Thumbnail may crop wide or tall images')
      assert.equal(item.position, '50% 50%')
      assert.ok(
        item.fillsFrame && item.fitsStrip,
        'Thumbnail and frame disagree: ' + JSON.stringify(item),
      )
    }
  }

  const showsRemove = (file) =>
    file.evaluate(
      (el) =>
        !!el
          .querySelector('button.remove')
          ?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
    )
  await input.waitFor()
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+,')
  await page.getByText('简体中文', { exact: true }).click()
  await page.keyboard.press('Escape')
  await page.mouse.move(2, 2)
  await input.fill('请对比和的构图。')
  await pasteBefore('和', sizes[0], 1)
  await pasteBefore('的构图', sizes[1], 2)
  assert.equal(await input.inputValue(), full)
  await checkImages(files, marks, sizes)
  assert.ok((await files.first().locator('img').boundingBox()).height > 44)
  await screenshot('image-mentions')
  assert.equal(await showsRemove(files.first()), false)
  const first = files.first()
  await first.locator('.thumb').focus()
  await page.keyboard.press('Tab')
  await page.waitForFunction(() => {
    const remove = document.activeElement
    return (
      remove.matches('.previews .remove') &&
      getComputedStyle(remove).opacity === '1' &&
      getComputedStyle(remove.parentElement.querySelector('.number')).opacity === '0'
    )
  })
  await input.focus()
  await zoom(files.first())
  await files.first().hover()
  await screenshot('image-mentions-hover')
  assert.equal(await showsRemove(files.first()), true)
  assert.equal(await showsRemove(files.last()), false)
  await files.first().locator('button.remove').click()
  await files.nth(1).waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), reduced)
  await checkImages(files, marks, [sizes[1]])

  // Inserting before the remaining photo must renumber it without swapping the files.
  await page.mouse.move(2, 2)
  await pasteBefore('和', sizes[0], 2)
  await checkImages(files, marks, sizes)
  assert.equal(await input.inputValue(), full)
  await input.press('Enter')
  await page
    .locator('.thread .prose')
    .filter({ hasText: 'Local test passed' })
    .waitFor({ timeout: 25000 })
  await photos.nth(1).waitFor()
  assert.equal(await prompt.innerText(), '请对比 image-1 和 image-2 的构图。')
  await checkImages(photos, links, sizes)
  assert.equal(await files.count(), 0)
  await screenshot('image-mentions-sent')
  assert.equal(await photos.locator('.remove').count(), 0)
  await zoom(photos.last())
  await links.first().click()
  const refImage = page.locator('dialog.image-viewer[open] img')
  assert.equal(await refImage.evaluate((el) => el.naturalWidth), sizes[0][0])

  // During a native dialog exit [open] is already gone, but the bitmap and
  // controls are still being painted. Final-state screenshots miss this jump.
  const drift = await refImage.evaluate(async (img) => {
    const dialog = img.closest('dialog')
    const tools = dialog.querySelector('.tools')
    await Promise.allSettled(dialog.getAnimations().map((a) => a.finished))
    const center = (node) => {
      const box = node.getBoundingClientRect()
      return [box.x + box.width / 2, box.y + box.height / 2]
    }
    const before = [...center(img), ...center(tools)]
    let delta = 0
    dialog.querySelector('button.close').click()
    if (dialog.open) throw new Error('Close button left the image viewer open')
    while (
      img.isConnected &&
      dialog.getBoundingClientRect().width &&
      +getComputedStyle(dialog).opacity
    ) {
      const sample = [...center(img), ...center(tools)]
      delta = Math.max(delta, ...sample.map((value, i) => Math.abs(value - before[i])))
      await new Promise(requestAnimationFrame)
    }
    return delta
  })
  assert.ok(drift < 0.5, 'Image or toolbar jumped by ' + drift + 'px during exit')
  await page.locator('dialog.image-viewer img').waitFor({ state: 'detached' })

  // Reverse an exit before the browser dispatches the old close event.
  await links.first().click()
  await refImage.waitFor()
  await links.first().evaluate(async (link) => {
    const dialog = document.querySelector('dialog.image-viewer')
    await Promise.allSettled(dialog.getAnimations().map((a) => a.finished))
    dialog.close()
    link.click()
  })
  await refImage.waitFor()
  await refImage.evaluate(async (img) => {
    await Promise.allSettled(
      img
        .closest('dialog')
        .getAnimations()
        .map((a) => a.finished),
    )
  })
  assert.equal(await refImage.evaluate((el) => el.naturalWidth), sizes[0][0])
  await page.keyboard.press('Escape')
  await refImage.waitFor({ state: 'hidden' })

  await page.setViewportSize({ width: 500, height: 680 })
  await prompt.hover()
  await user.locator('button.edit-message').click()
  await marks.nth(1).waitFor()
  assert.equal(await input.inputValue(), full)
  await checkImages(files, marks, sizes)
  await screenshot('image-mentions-narrow')
  await page.locator('.composer button.cancel-edit').click()
  await photos.nth(1).waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(await files.count(), 0)
  await checkImages(photos, links, sizes)
  await screenshot('image-mentions-narrow-sent')

  // Only the strip should overflow. Scroll from either initial position to
  // both ends via real horizontal wheel input, including the first thumbnail.
  async function checkStrip(selector) {
    const strip = page.locator(selector)
    const distance = await strip.evaluate((el) => {
      const cards = Array.from(el.querySelectorAll('.file'), (item) => item.getBoundingClientRect())
      if (
        !cards.every(
          (box, i) => Math.abs(box.top - cards[0].top) < 1 && (!i || box.left >= cards[i - 1].right),
        )
      )
        throw Error('Thumbnails wrapped or changed order')
      for (let node = el.parentElement; node; node = node.parentElement) {
        if (
          (node === document.scrollingElement || /auto|scroll/.test(getComputedStyle(node).overflowX)) &&
          node.scrollWidth > node.clientWidth + 1
        )
          throw Error('Overflow outside image strip: ' + node.className)
      }
      return el.scrollWidth - el.clientWidth
    })
    assert.ok(distance > 0, 'Expected scrollable thumbnails')
    await strip.hover()
    for (const direction of [-1, 1]) {
      await page.mouse.wheel(direction * (distance + 1), 0)
      await page.waitForFunction(
        ({ selector, direction }) => {
          const el = document.querySelector(selector)
          const row = el.getBoundingClientRect()
          const cards = el.querySelectorAll('.file')
          const card = direction < 0 ? cards[0] : cards[cards.length - 1]
          const edge = card.getBoundingClientRect()
          const badge = card.querySelector('.corner').getBoundingClientRect()
          return edge.left >= row.left - 1 && badge.right <= row.right + 1
        },
        { selector, direction },
      )
    }
  }
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  const panorama = [1152, 960, 1024, 880].map((width) => [width, 144])
  await input.fill('请按顺序查看这些图片。')
  for (const [i, size] of panorama.entries()) await pasteBefore('。', size, i + 1)
  await checkImages(files, marks, panorama)
  await checkStrip('.composer .previews')
  await input.press('Enter')
  await page
    .locator('.thread .prose')
    .filter({ hasText: 'Local test passed' })
    .waitFor({ timeout: 25000 })
  await photos.nth(panorama.length - 1).waitFor()
  await checkImages(photos, links, panorama)
  await checkStrip('.thread article.user .images')
})
