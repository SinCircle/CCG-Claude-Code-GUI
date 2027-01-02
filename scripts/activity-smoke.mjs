// Windows · node scripts/activity-smoke.mjs
// Sample the real transcript footer in Edge, with synthetic activity and no native host.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/activity-vite-cache',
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
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  async function settleDisclosure(locator) {
    await locator.evaluate(async (node) => {
      await new Promise(requestAnimationFrame)
      await Promise.all(node.getAnimations().map((a) => a.finished))
    })
  }
  // Compare painted positions, not whitespace in the DOM. A parent flex
  // gap before the first dot used to make it wider than every other one.
  async function checkSeparators(line) {
    const gaps = await line.evaluate((row) => {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      const parts = []
      while (walker.nextNode()) {
        const node = walker.currentNode
        const text = node.data.trim()
        if (!text) continue
        const start = node.data.indexOf(text)
        const range = new Range()
        range.setStart(node, start)
        range.setEnd(node, start + text.length)
        const rect = range.getBoundingClientRect()
        if (rect.width) parts.push({ text, rect })
      }
      return parts.flatMap(({ text, rect }, i) =>
        text === '·' ? [rect.left - parts[i - 1].rect.right, parts[i + 1].rect.left - rect.right] : [],
      )
    })
    assert.ok(
      gaps.length >= 4 && Math.min(...gaps) > 0 && Math.max(...gaps) - Math.min(...gaps) < 0.5,
      'Uneven separators: ' + JSON.stringify(gaps),
    )
  }
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.goto(base)
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const app = ui.app
    app.historyOpen = false
    app.view = 'chat'
    app.status = 'ready'
    app.events = [{ type: 'user', message: { role: 'user', content: 'Check the project' } }]
    const started = Date.now() - 90000
    const tasks = {}
    function rows(category, count) {
      return Array.from({ length: count }, (_, i) => {
        const key = category + i
        const name = category === 'agents' ? 'Composition and crop exploration ' + i : undefined
        tasks[key] = { started, usage: name ? { total_tokens: 30500 } : undefined }
        return { key, category, target: key, name, detail: 'Inspect the project directory ' + i }
      })
    }
    const agents = rows('agents', 2)
    const extra = [...rows('workflows', 1), ...rows('monitor', 1)]
    const items = rows('tasks', 24)
    app.tasks = tasks
    // These fixtures supply metrics only. Start without the derived jobs,
    // even when the first paint takes longer than the visibility delay.
    app.background = []
    window.updateActivity = ([a, n, lang, includeExtra]) => {
      if (lang) app.setLang(lang)
      // New jobs are prepended, so each change also moves the first-row icon.
      app.background = [
        ...agents.slice(0, a),
        ...(includeExtra ? extra : []),
        ...items.slice(items.length - n),
      ]
    }
  })
  await page.locator('.thread').waitFor()
  const bar = page.locator('.activity-bar')
  const category = (id) => bar.locator('.categories button[data-category="' + id + '"]')
  // Include the per-task visibility delay, then inspect painted frames, not just final DOM.
  async function change(action, motion = 'animate') {
    const sizes = await page.evaluate(async (action) => {
      const size = () => {
        const bar = document.querySelector('.activity-bar')
        if (action.event)
          return bar?.querySelector('[data-category="goal"]')?.getBoundingClientRect().width ?? 0
        return bar?.getBoundingClientRect().height ?? 0
      }
      const frames = [size()]
      const start = performance.now()
      if (typeof action === 'string')
        document
          .querySelector('.activity-bar .categories button[data-category="' + action + '"]')
          .click()
      else if (Array.isArray(action)) window.updateActivity(action)
      else {
        const { app } = (await import('/src/lib/session.svelte.ts')).ui
        if (action.event) app.consume(action.event)
        else app.events = action.events
      }
      while (performance.now() - start < 560) {
        await new Promise(requestAnimationFrame)
        frames.push(size())
      }
      return frames
    }, action)
    if (motion === 'steady') {
      assert.ok(Math.max(...sizes) - Math.min(...sizes) < 1, 'Hidden activity moved the panel')
      return
    }
    if (motion === 'settle') return
    const lo = Math.min(sizes[0], sizes.at(-1))
    const hi = Math.max(sizes[0], sizes.at(-1))
    const middle = sizes.filter((s) => s > lo + 0.5 && s < hi - 0.5).map(Math.round)
    assert.ok(
      new Set(middle).size >= 2,
      'Missing motion for ' + JSON.stringify(action) + ': ' + sizes.map(Math.round),
    )
  }
  async function check(id, count = 0) {
    const state = await bar.evaluate((root) => {
      const buttons = [...root.querySelectorAll('.categories button[data-category]')]
      const entries = [...root.querySelectorAll('.activity-details .entry')]
      const bounds = root.getBoundingClientRect()
      const header = buttons.map((b) => b.getBoundingClientRect())
      const rects = entries.map((b) => b.getBoundingClientRect())
      const icon = root.querySelector('.symbol')?.getBoundingClientRect()
      const center = (r) => r.top + r.height / 2
      return {
        selected: buttons.filter((b) => b.ariaExpanded === 'true').map((b) => b.dataset.category),
        sides: entries.map((b) => b.dataset.side),
        labelsFit: header.every(
          (r, i) =>
            r.width > 0 &&
            r.left >= bounds.left - 1 &&
            r.right <= bounds.right + 1 &&
            (!i || r.left >= header[i - 1].right - 1),
        ),
        belowHeader: rects.every(
          (r, i) => r.height > 0 && r.top >= (i ? rects[i - 1].bottom : header[0].bottom) - 1,
        ),
        aligned: rects.length ? icon && Math.abs(center(icon) - center(rects[0])) < 1 : !icon,
      }
    })
    assert.deepEqual(state.selected, id ? [id] : [])
    assert.deepEqual(state.sides, Array(count).fill(id))
    assert.ok(state.labelsFit && state.belowHeader, 'Overlapping or clipped activity controls')
    assert.ok(state.aligned, 'The icon must follow the first visible row')
  }
  await change([2, 4])
  await check()
  assert.match(await category('agents').innerText(), /Subagents/)
  assert.match(await category('tasks').innerText(), /Tasks/)
  await change('agents')
  await check('agents', 2)
  const entry = bar.locator('.entry').first()
  for (const width of [1050, 420, 1050]) {
    await page.setViewportSize({ width, height: 740 })
    const layout = await entry.evaluate((row) => ({
      clipped: [...row.querySelectorAll('.label')].some((el) => el.scrollWidth > el.clientWidth + 1),
      overflow: row.scrollWidth - row.clientWidth,
      height: row.offsetHeight,
    }))
    assert.equal(layout.clipped, width === 420, JSON.stringify(layout))
    assert.ok(layout.overflow <= 1 && layout.height <= 24, JSON.stringify(layout))
  }
  await change([2, 7], 'steady')
  await check('agents', 2)
  await change('tasks')
  await check('tasks', 7)
  await change([2, 6])
  await change([2, 7])
  await check('tasks', 7)
  // Bring the same job back while its exit is still playing.
  await page.evaluate(() => window.updateActivity([2, 6]))
  await page.waitForTimeout(40)
  await change([2, 7], 'settle')
  await check('tasks', 7)
  await change('tasks')
  await check()

  // Measure both sides of each dot, including the padding of the next button.
  async function separators() {
    return bar.locator('.categories').evaluate(async (header) => {
      await Promise.all(header.getAnimations({ subtree: true }).map((a) => a.finished))
      const buttons = [...header.querySelectorAll('button')]
      return buttons.slice(0, -1).map((button, i) => {
        const dot = getComputedStyle(button, '::after')
        const arrow = button.querySelector('.arrow')
        const box = arrow.getBoundingClientRect()
        return {
          count: button.querySelector('.count').getBoundingClientRect().right,
          next: buttons[i + 1].querySelector('.category').getBoundingClientRect().left,
          center:
            button.getBoundingClientRect().right - parseFloat(dot.right) - parseFloat(dot.width) / 2,
          chevron: box.left + box.width / 2,
          visible: [dot.opacity, getComputedStyle(arrow).opacity],
        }
      })
    })
  }
  await change([0, 2, 'en', true], 'steady')
  for (const width of [1050, 420]) {
    await page.setViewportSize({ width, height: 560 })
    assert.match(await category('workflows').innerText(), width === 420 ? /Flows/ : /Workflows/)
    const layout = await separators()
    assert.equal(layout.length, 2)
    for (const { count, next, center, chevron, visible } of layout) {
      assert.ok(Math.abs(center - (count + next) / 2) < 0.1, 'Off-center activity separator')
      assert.ok(next - count <= 22 && Math.abs(chevron - center) < 0.1)
      assert.deepEqual(visible, ['1', '0'])
    }
    await category('workflows').hover()
    layout[0].visible = ['0', '1']
    assert.deepEqual(await separators(), layout, 'Hover must swap the dot in place')
    await page.mouse.move(0, 0)
  }
  await change([2, 24, 'zh'], 'steady')
  assert.match(await category('tasks').innerText(), /任务/)
  await change('tasks')
  await check('tasks', 24)
  assert.ok(await bar.locator('.activity-details').evaluate((el) => el.scrollHeight > el.clientHeight))
  // Interrupt active transitions instead of waiting for Playwright's stability checks.
  for (const id of ['agents', 'tasks', 'tasks', 'agents']) {
    await category(id).evaluate((button) => button.click())
    await page.waitForTimeout(48)
  }
  await change([2, 3], 'settle')
  await check('agents', 2)
  await change([0, 3])
  await check()
  await change([2, 3], 'steady')
  await check()
  await category('tasks').press('Enter')
  await change([0, 1], 'settle')
  await check('tasks', 1)
  await change([0, 0])
  assert.equal(await bar.count(), 0)

  // Entering a chat with a goal already set must animate the whole bar.
  // A later goal alongside other categories animates only its own width.
  const goal = category('goal')
  const condition = '完善世界观，补充角色和场景。'.repeat(12)
  const setGoal = { type: 'active_goal', value: { condition } }
  const clearGoal = { type: 'active_goal', value: null }
  async function goalHeader(name) {
    assert.equal(await goal.innerText(), name)
    assert.equal(await goal.getAttribute('aria-label'), name)
    assert.equal(await goal.getAttribute('title'), name)
    assert.equal(await goal.getAttribute('aria-expanded'), 'false')
    assert.equal(await bar.locator('.goal-body').count(), 0)
  }
  await page.setViewportSize({ width: 420, height: 650 })
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.setLang('zh')
    // Drop the metrics fixtures so a transcript change cannot revive them as jobs.
    app.tasks = {}
    app.events = []
  })
  await page.locator('.thread').waitFor({ state: 'detached' })
  await change({ events: [{ type: 'user', message: { content: '继续' } }, setGoal] })
  await goalHeader('目标')
  await change('goal')
  assert.equal(await bar.locator('.goal-body').innerText(), condition)
  await change('goal')
  await goalHeader('目标')
  await change({ events: [clearGoal] })
  assert.equal(await bar.count(), 0)

  // Synthetic /goal receipts must not repeat the prompt in the header.
  await page.evaluate(async (condition) => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.events = [{ type: 'user', message: { content: '/goal ' + condition } }]
    app.consume({
      type: 'assistant',
      message: { model: '<synthetic>', content: [{ type: 'text', text: 'Goal set: ' + condition }] },
    })
  }, condition)
  await goal.waitFor()
  assert.equal(await page.locator('.timeline .prompt').innerText(), '/goal ' + condition)
  assert.doesNotMatch(await page.locator('.timeline').innerText(), /Goal set:/)
  await change([2, 3, 'en', true], 'settle')
  await goalHeader('Goal')
  assert.ok(
    await bar
      .locator('.category')
      .evaluateAll((nodes) => nodes.every((node) => node.clientWidth >= node.scrollWidth)),
  )
  await goal.press('Enter')
  await bar.locator('.goal-body').waitFor()
  assert.equal(await bar.locator('.goal-body').innerText(), condition)
  await change('agents', 'settle')
  await check('agents', 2)
  await goalHeader('Goal')
  await page.evaluate(async (clear) => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.consume(clear)
  }, clearGoal)
  await goal.waitFor({ state: 'detached' })
  await change([0, 0], 'settle')

  // Drive the real CLI event projections, including the shared agent title,
  // action, and usage. No native calls or archived sessions are involved.
  await page.setViewportSize({ width: 1280, height: 740 })
  const title = 'Reports/整理上月统计数据'
  await page.evaluate(async (title) => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const { app } = ui
    app.setLang('en')
    const tool = (name, id, input) => ({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id, name, input }] },
    })
    app.events = [...app.events, tool('Agent', 'launch', { description: title })]
    app.tasks = {
      review: {
        task_id: 'review',
        tool_use_id: 'launch',
        task_type: 'local_agent',
        started: Date.now() - 108000,
        usage: { total_tokens: 43500 },
      },
      shell: { task_id: 'shell', task_type: 'local_bash' },
      watch: { task_id: 'watch', task_type: 'monitor' },
    }
    window.agentStep = (name, input) => {
      app.events = [...app.events, { ...tool(name, name, input), parent_tool_use_id: 'launch' }]
    }
    window.agentStep('Bash', { description: 'Compare CSV/JSON/XML exports', command: 'npm test' })
    app.openAgent()
  }, title)
  await category('agents').click()
  await bar.locator('.entry .agent-name').waitFor()
  await change({ event: setGoal })
  await goalHeader('Goal')
  await check('agents', 1)
  await change({ event: clearGoal })
  await check('agents', 1)
  assert.deepEqual(
    await bar
      .locator('.categories button')
      .evaluateAll((buttons) => buttons.map((b) => b.dataset.category)),
    ['agents', 'monitor'],
  )
  const agent = page.locator('.agents .agent')
  await agent.locator('.tool-icon.active[data-tool="Bash"]').waitFor()
  await agent.locator('.run-icon[data-state="running"] .spin').waitFor()
  const summary = agent.locator('.agent-summary')
  assert.ok((await summary.boundingBox()).height <= 41, 'Agent summary exceeded two lines')
  const titleBox = await summary.locator('.title').boundingBox()
  const usageBox = await summary.locator('.task-metrics').boundingBox()
  assert.ok(Math.abs(titleBox.y - usageBox.y) < 1, 'Usage must stay on the title line')
  for (const row of [agent, bar.locator('.entry')]) {
    const text = await row.innerText()
    assert.equal(text.split(title).length, 2)
    assert.ok(text.includes('Compare CSV/JSON/XML exports'))
    assert.match(text, /1m \d+s/)
    assert.match(text, /43\.5k/)
  }
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.events = [
      ...app.events,
      {
        type: 'user',
        parent_tool_use_id: 'launch',
        message: { content: [{ type: 'tool_result', tool_use_id: 'Bash', content: 'OK' }] },
      },
    ]
  })
  const resting = agent.locator('.tool-icon[data-tool="Bash"]:not(.active)')
  await resting.waitFor()
  assert.equal(await resting.evaluate((el) => el.getAnimations({ subtree: true }).length), 0)
  assert.equal(await agent.locator('.run-icon[data-state="running"] .spin').count(), 1)
  await page.evaluate(() => window.agentStep('Read', { file_path: '/project/notes.md' }))
  await agent.locator('.tool-icon.active[data-tool="Read"]').waitFor()
  await agent.locator('.roll-out').waitFor({ state: 'attached', timeout: 1000 })
  assert.equal(await agent.locator('.roll-in').innerText(), 'Reading notes.md')
  assert.equal(await bar.locator('.entry .detail .roll-in').innerText(), 'Reading notes.md')
  assert.equal(await agent.locator('.title').innerText(), title)

  // A routed shell progress event is not an agent. A nested Agent call
  // belongs below its caller even before the CLI assigns it a task ID.
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    window.beforeNested = { events: app.events, tasks: app.tasks }
    app.tasks = {
      ...app.tasks,
      shell: { ...app.tasks.shell, tool_use_id: 'cmd', description: 'Extract threads' },
    }
    app.events = [
      ...app.events,
      {
        type: 'tool_progress',
        parent_tool_use_id: 'cmd',
        task_description: 'Extract threads',
      },
    ]
    window.agentStep('Agent', { description: 'Check references' })
    app.events = [
      ...app.events,
      {
        type: 'assistant',
        parent_tool_use_id: 'Agent',
        message: {
          content: [
            { type: 'tool_use', id: 'child-read', name: 'Read', input: { file_path: 'notes.md' } },
          ],
        },
      },
    ]
  })
  const footerAgents = bar.locator('.entry[data-side="agents"]')
  await footerAgents.nth(1).locator('.agent-name').waitFor()
  assert.deepEqual(await agent.locator('.title').allInnerTexts(), [title, 'Check references'])
  const spinning = await agent
    .locator('.run-icon .spin')
    .evaluateAll((icons) =>
      icons.map((icon) =>
        icon
          .getAnimations()
          .some((anim) => anim.animationName === 'spin' && anim.playState === 'running'),
      ),
    )
  assert.deepEqual(spinning, [true, true])
  for (const items of [agent, footerAgents]) {
    const inset = await items.evaluateAll((nodes) =>
      nodes.map((node) => parseFloat(getComputedStyle(node).paddingLeft)),
    )
    assert.deepEqual(
      inset.map((value) => value - inset[0]),
      [0, 22],
    )
  }
  await footerAgents.nth(1).click()
  assert.equal(await page.locator('.agents h3').innerText(), 'Check references')
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.events = [
      ...app.events,
      {
        type: 'assistant',
        parent_tool_use_id: 'Agent',
        message: { content: [{ type: 'text', text: 'References verified' }] },
      },
    ]
  })
  await page.locator('.agents .activity').getByText('References verified').waitFor()
  // Synchronous launches have no registered tasks. The footer must keep both
  // entries even with the panel closed, and update the panel on reopening.
  const synchronous = await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.side = ''
    app.tasks = {}
    app.busy = true
    return app.background.map(({ name }) => name)
  })
  assert.deepEqual(synchronous, [title, 'Check references'])
  await page.locator('.agents').waitFor({ state: 'detached' })
  await footerAgents.nth(1).click()
  await page.locator('.agents h3').waitFor()
  assert.equal(await page.locator('.agents h3').innerText(), 'Check references')
  await page.locator('.agents .back').click()
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.busy = false
    Object.assign(app, window.beforeNested)
    delete window.beforeNested
  })
  await footerAgents.nth(1).waitFor({ state: 'detached' })

  // Put History below a wide output and force a vertical scrollbar on expansion.
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.control = async () => ({ output: 'wide output '.repeat(100) })
    const tasks = { ...app.tasks }
    for (const kind of ['local_agent', 'local_bash', 'monitor']) {
      for (let i = 0; i < 8; i++) {
        const id = kind + i
        tasks[id] = {
          task_id: id,
          task_type: kind,
          description: 'Finished task ' + i,
          subtype: 'task_notification',
          status: 'completed',
          usage: { total_tokens: 365700, duration_ms: 1584000 },
        }
      }
    }
    app.tasks = tasks
  })
  await page.setViewportSize({ width: 1050, height: 400 })
  async function checkIndicator(row) {
    await row.scrollIntoViewIfNeeded()
    await page.mouse.move(2, 2)
    const sample = () =>
      row.evaluate(async (el) => {
        const slot = el.querySelector('.row-indicator')
        const rest = slot.querySelector('.rest')
        const arrow = slot.querySelector('.arrow')
        const status = rest.querySelector('.run-icon')
        const center = (node) => {
          const rect = node.getBoundingClientRect()
          return [rect.x + rect.width / 2, rect.y + rect.height / 2]
        }
        await Promise.all(
          slot
            .getAnimations({ subtree: true })
            .filter((a) => a instanceof CSSTransition)
            .map((a) => a.finished),
        )
        return {
          state: getComputedStyle(rest).opacity,
          arrow: getComputedStyle(arrow).opacity,
          statusCenter: center(status),
          arrowCenter: center(arrow),
          right: el.getBoundingClientRect().right - status.getBoundingClientRect().right,
          metrics: el.querySelector('.task-metrics')?.getBoundingClientRect().right,
        }
      })
    const before = await sample()
    assert.deepEqual([before.state, before.arrow], ['1', '0'])
    assert.deepEqual(before.statusCenter, before.arrowCenter)
    assert.equal(before.right, 8)
    await row.hover()
    const hover = await sample()
    assert.deepEqual(hover, { ...before, state: '0', arrow: '1' })
    await page.mouse.move(2, 2)
    assert.deepEqual(await sample(), before)
  }
  for (const tab of ['agents', 'tasks', 'monitor']) {
    await page.evaluate(async (tab) => {
      const { app } = (await import('/src/lib/session.svelte.ts')).ui
      app.side = tab
    }, tab)
    const panel = page.locator('#view-' + tab)
    if (tab === 'tasks') await panel.locator('[data-job="shell"] button.job').click()
    if (tab !== 'agents') {
      const output = panel.locator('.job-output')
      await output.waitFor()
      assert.ok(await output.evaluate((el) => el.scrollWidth > el.clientWidth))
    }
    const heading = panel.locator('button.heading')
    await heading.hover()
    assert.equal(await heading.locator('.count').innerText(), '8')
    const bounds = await heading.evaluate((button) => {
      const box = button.getBoundingClientRect()
      const aligned = [...button.children].every((child) => {
        const r = child.getBoundingClientRect()
        return Math.abs(r.top + r.height / 2 - box.top - box.height / 2) < 1
      })
      const scroll = button.closest('.jobs, .entries')
      return {
        aligned,
        radius: parseFloat(getComputedStyle(button).borderRadius),
        overflow: scroll.scrollWidth - scroll.clientWidth,
        width: box.width,
      }
    })
    assert.ok(bounds.aligned && bounds.radius >= 7 && !bounds.overflow, JSON.stringify(bounds))
    await heading.press('Enter')
    await panel.locator('.past .job, .past .agent').last().waitFor()
    await page.waitForTimeout(240)
    assert.equal(await heading.getAttribute('aria-expanded'), 'true')
    assert.equal((await heading.boundingBox()).width, bounds.width)
    if (tab === 'agents') {
      const finished = panel.locator('.past .agent').first()
      await checkIndicator(finished)
      await heading.focus()
      await page.keyboard.press('Tab')
      await finished.locator('.row-indicator .arrow').evaluate(async (el) => {
        await Promise.all(el.getAnimations().map((a) => a.finished))
      })
      assert.equal(await finished.evaluate((el) => el.matches(':focus-visible')), true)
      assert.equal(
        await finished.locator('.row-indicator .arrow').evaluate((el) => getComputedStyle(el).opacity),
        '1',
      )
    }
    await heading.press('Space')
    await panel.locator('.past .job, .past .agent').last().waitFor({ state: 'detached' })
    assert.equal(await heading.getAttribute('aria-expanded'), 'false')
  }
  // A single live workflow can contain successful, failed and interrupted
  // workers. Its title may exist only on the tool receipt.
  const workflowName = '复核 R08/09/11/13 片尾字幕4K'
  await page.evaluate(async (name) => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.side = ''
    app.events = [
      { type: 'user', message: { role: 'user', content: 'Review' } },
      {
        type: 'user',
        tool_use_result: { taskType: 'local_workflow', taskId: 'run', summary: name },
        message: { content: [{ type: 'tool_result', tool_use_id: 'flow' }] },
      },
    ]
    app.tasks = {
      run: {
        task_id: 'run',
        task_type: 'local_workflow',
        started: Date.now() - 218000,
        usage: { total_tokens: 0 },
        workflow_progress: ['progress', 'paused', 'killed', 'done', 'error'].map((state, i) => ({
          type: 'workflow_agent',
          state,
          index: i + 1,
          phaseIndex: 1,
          phaseTitle: 'Review',
          agentId: 'worker' + i,
          label: 'Review section ' + (i + 1),
        })),
      },
    }
  }, workflowName)
  await category('workflows').click()
  const flow = bar.locator('.entry[data-side="workflows"]')
  await flow.getByText(workflowName, { exact: true }).waitFor()
  assert.doesNotMatch(await flow.innerText(), /Waiting|·\s*0\b/)
  await flow.click()
  const pane = page.locator('#view-workflows')
  await pane.locator('.worker').last().waitFor()
  assert.equal(await pane.locator('.run .name').innerText(), workflowName)
  const phase = pane.locator('.phase-title')
  await checkIndicator(pane.locator('.worker').nth(3))
  const states = [
    ['running', 'loader-circle', 'Running'],
    ['paused', 'pause', 'Paused'],
    ['stopped', 'ban', 'Stopped'],
    ['completed', 'check', 'Completed'],
    ['failed', 'triangle-alert', 'Failed'],
  ]
  for (const [i, [state, icon, label]] of states.entries()) {
    const mark = pane.locator('.worker').nth(i).locator('.run-icon')
    assert.equal(await mark.getAttribute('data-state'), state)
    assert.equal(await mark.getAttribute('aria-label'), label)
    assert.equal(await mark.locator('.lucide-' + icon).count(), 1)
  }
  // State is conveyed by the glyph. Match the adjacent count in either theme.
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await page.waitForFunction((dark) => {
      if (document.documentElement.classList.contains('dark') !== dark) return false
      const panel = document.querySelector('#view-workflows')
      const count = getComputedStyle(panel.querySelector('.phase-title .fraction')).color
      const icons = [...panel.querySelectorAll('.run-icon svg')]
      return icons.length && icons.every((svg) => getComputedStyle(svg).stroke === count)
    }, colorScheme === 'dark')
  }
  for (const expanded of ['true', 'false']) {
    assert.equal(await phase.getAttribute('aria-expanded'), expanded)
    assert.equal(await phase.locator(':scope > .run-icon[data-state="running"]').count(), 1)
    assert.equal(await phase.locator('.exceptions [data-state="failed"]').count(), 1)
    await phase.click()
  }

  // A launch receipt can leave the CLI idle while commands are still running.
  // Replay each batch through the session so it decides which replies are final.
  await page.setViewportSize({ width: 1280, height: 740 })
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.side = ''
    app.events = []
    app.tasks = {}
    app.control = async ({ task_id }) => ({ output: 'Output for ' + task_id })
  })
  const send = (...events) =>
    page.evaluate(async (events) => {
      const { app } = (await import('/src/lib/session.svelte.ts')).ui
      for (const event of events) app.consume(event)
      app.flush()
    }, events)
  const setLanguage = (lang) =>
    page.evaluate(async (lang) => {
      const { app } = (await import('/src/lib/session.svelte.ts')).ui
      app.setLang(lang)
    }, lang)
  const status = (status) => ({ type: 'system', subtype: 'status', status })
  const calls = ['Bash', 'PowerShell'].map((name) => ({
    type: 'tool_use',
    name,
    id: 'call-' + name,
    input: { command: 'npm test', description: 'Run tests in ' + name, run_in_background: true },
  }))
  const jobs = calls.map(({ id, name }) => ({
    task_id: 'job-' + name,
    tool_use_id: id,
    task_type: 'local_bash',
  }))
  const snapshot = (n) => ({
    type: 'system',
    subtype: 'background_tasks_changed',
    tasks: jobs.slice(0, n),
  })
  const launched = Date.now() - 12000
  const stamp = (ms) => new Date(launched + ms).toISOString()
  const receipt = { type: 'result', subtype: 'success', queued_turn_count: 0 }
  await send(
    { type: 'user', timestamp: stamp(0), message: { content: 'Run both' } },
    status('requesting'),
    { type: 'assistant', message: { content: calls } },
    snapshot(2),
    {
      type: 'user',
      message: {
        content: calls.map(({ id }) => ({ type: 'tool_result', tool_use_id: id, content: 'Started' })),
      },
    },
  )
  const thread = page.locator('.thread')
  const tools = thread.locator('button.summary.live')
  await tools.waitFor()
  await tools.click()
  const inspect = thread.locator('.tool-row .inspect[aria-label="View background command"]')
  await inspect.first().waitFor()
  assert.deepEqual(await inspect.allInnerTexts(), ['Running in background', 'Running in background'])
  async function checkShellMotion(bash, powershell) {
    const moving = await thread
      .locator('.tool-row svg.tool-icon')
      .evaluateAll((icons) =>
        Object.fromEntries(
          icons.map((icon) => [
            icon.dataset.tool,
            icon
              .getAnimations({ subtree: true })
              .some((a) => a.playState === 'running' && a.effect.getTiming().iterations === Infinity),
          ]),
        ),
      )
    assert.deepEqual(moving, { Bash: bash, PowerShell: powershell })
  }
  async function inspectCommand(trigger, shell) {
    await trigger.click()
    const output = page.locator('#view-tasks [data-job="job-' + shell + '"] .job-output')
    assert.equal(await output.innerText(), 'Output for job-' + shell)
    await page.evaluate(async () => {
      const { app } = (await import('/src/lib/session.svelte.ts')).ui
      app.side = ''
    })
  }
  await checkShellMotion(true, true)
  assert.equal(await tools.locator('.glyph .tool-icon.active').count(), 0)
  await inspectCommand(inspect.first(), 'Bash')
  const report = 'Both started'
  const progressReport = thread.getByText(report, { exact: true })
  const worked = thread.locator('.process > .summary')
  const commands = category('commands')
  await send({ type: 'assistant', message: { content: report, stop_reason: 'end_turn' } })
  await progressReport.waitFor()
  assert.equal(await worked.count(), 0)
  assert.equal(await commands.count(), 0, 'Do not duplicate live tools in the footer')
  await send({ ...receipt, timestamp: stamp(5000), duration_ms: 5000, result: report })
  assert.equal(await worked.count(), 0, 'The launch receipt folded a progress report')
  await commands.waitFor({ timeout: 3000 })
  assert.equal(await commands.getAttribute('aria-label'), 'Background commands 2')
  // A visible button can still be in the first frame of the footer intro.
  // Measure disclosure from the settled, collapsed height.
  await settleDisclosure(bar)
  const reportBox = await progressReport.boundingBox()
  assert.ok((await commands.boundingBox()).y >= reportBox.y + reportBox.height)
  await checkShellMotion(true, true)
  await change('commands')
  await check('commands', 2)
  assert.equal(await commands.locator('.count').innerText(), '2')
  const shellEntries = bar.locator('.entry[data-side="commands"]')
  assert.doesNotMatch(await bar.innerText(), /npm test/)
  await inspectCommand(shellEntries.filter({ hasText: 'Run tests in PowerShell' }), 'PowerShell')
  await send(snapshot(1))
  await shellEntries.nth(1).waitFor({ state: 'detached' })
  assert.equal(await commands.getAttribute('aria-label'), 'Background commands 1')
  await setLanguage('zh')
  assert.equal(await commands.locator('.category').innerText(), '后台命令')
  assert.equal(await commands.locator('.count').innerText(), '1')
  await setLanguage('en')
  assert.match(await shellEntries.innerText(), /Run tests in Bash/)
  assert.equal(await worked.count(), 0)
  await checkShellMotion(true, false)
  await send(
    { type: 'system', subtype: 'task_notification', ...jobs[0], status: 'completed' },
    snapshot(0),
  )
  await bar.waitFor({ state: 'detached' })
  await checkShellMotion(false, false)
  assert.ok(await progressReport.isVisible())
  assert.equal(await worked.count(), 0, 'A task notification is not the final answer')

  // An automatic wake has no new prompt. Stream the answer in place until
  // end_turn, even for CLI deltas with no clock of their own.
  await send(status('requesting'), {
    type: 'assistant',
    message: {
      content: [{ type: 'tool_use', id: 'log', name: 'Read', input: { file_path: 'results.log' } }],
    },
  })
  await tools.filter({ hasText: 'Reading results.log' }).waitFor()
  assert.ok(await progressReport.isVisible())
  assert.equal(await worked.count(), 0)
  const answer = 'Both test suites passed'
  const finalReply = thread.getByText(answer, { exact: true })
  const delta = (text) => ({
    type: 'stream_event',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  })
  await send(
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'log', content: 'ok' }] } },
    {
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    },
  )
  assert.equal(await worked.count(), 0)
  await send(delta('Both'))
  await thread.locator('.status.reporting').waitFor()
  await thread.getByText('Both', { exact: true }).waitFor()
  assert.ok(await progressReport.isVisible())
  assert.equal(await worked.count(), 0)
  await send(delta(' test suites passed'))
  await finalReply.waitFor()
  assert.equal(await worked.count(), 0)
  await send({ type: 'assistant', message: { content: answer, stop_reason: 'end_turn' } })
  const disclosure = await worked.elementHandle()
  await progressReport.waitFor({ state: 'detached' })
  assert.equal(await worked.getAttribute('aria-expanded'), 'false')
  assert.equal(await thread.locator('.process + article .prose').innerText(), answer)
  await worked.click()
  const body = thread.locator('.process-body')
  // Scrolling to a button mid-transition can move the hovered line out
  // from under the pointer. Test both buttons in the open scroll viewport.
  await settleDisclosure(body)
  await body.getByText(report, { exact: true }).hover()
  const reportActions = body.locator('article').filter({ hasText: report }).locator('.reply-copy')
  await reportActions.locator('[data-copy-image]').hover()
  await reportActions.locator('[data-copy]').hover()
  assert.equal(await worked.getAttribute('aria-expanded'), 'true')
  await send({
    ...receipt,
    timestamp: stamp(12000),
    duration_ms: 3000,
    origin: { kind: 'task-notification' },
    result: answer,
  })
  assert.ok(await disclosure.evaluate((el) => el.isConnected))
  assert.deepEqual(await worked.allInnerTexts(), ['Worked for 12s'])
  assert.equal(await worked.getAttribute('aria-expanded'), 'true')
  assert.equal(await thread.locator('.process + article .prose').innerText(), answer)
  await body.getByText(report, { exact: true }).waitFor()
  assert.equal(await body.locator('section > .summary').count(), 2)
  assert.equal(await body.getByText(answer, { exact: true }).count(), 0)
  await worked.click()
  await thread.locator('.fold-body').waitFor({ state: 'detached' })

  // Several monitors can have identical descriptions. Jump by invocation,
  // even to the bottom of a long list, and keep the selected output on exit.
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    const { updateTasks } = await import('/src/lib/agents.ts')
    const calls = Array.from({ length: 24 }, (_, i) => ({
      type: 'tool_use',
      id: 'call-' + i,
      name: 'Monitor',
      input: { description: 'Watch files', command: 'echo ' + i },
    }))
    app.busy = true
    app.events = [
      { type: 'user', message: { content: 'Watch files' } },
      { type: 'assistant', message: { content: calls } },
    ]
    app.tasks = updateTasks(
      {},
      {
        subtype: 'background_tasks_changed',
        tasks: calls.map(({ id }, i) => ({
          task_id: 'watch-' + i,
          tool_use_id: id,
          task_type: 'local_bash',
          status: i === 23 ? 'completed' : 'running',
        })),
      },
    )
  })
  await tools.click()
  const monitors = thread.getByRole('button', { name: 'View monitor' })
  const panel = page.locator('#view-monitor')
  const history = panel.locator('button.heading')
  const firstOutput = panel.locator('[data-job="watch-0"] .job-output')
  await monitors.first().click()
  assert.equal(await firstOutput.innerText(), 'Output for watch-0')
  await page.waitForFunction(
    () => {
      const output = document.querySelector('#view-monitor [data-job="watch-0"] .job-output')
      return output && output.getBoundingClientRect().bottom <= innerHeight
    },
    null,
    { timeout: 2000 },
  )
  await history.click()
  await history.click()
  await panel.locator('.past').waitFor({ state: 'detached' })
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.consume({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'watch-0',
      status: 'completed',
    })
  })
  await panel.locator('.past [data-job="watch-0"] .job-output').waitFor()
  await history.click()
  await firstOutput.waitFor({ state: 'detached' })
  await monitors.nth(1).click()
  await panel.locator('[data-job="watch-1"] .job-output').waitFor()
  await monitors.first().click()
  await firstOutput.waitFor()
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.side = ''
    app.tasks = {}
    app.events = []
    app.busy = false
  })
  await thread.locator('.fold-body').waitFor({ state: 'detached' })

  // The CLI tracks both Bash and PowerShell commands as local_bash.
  // Advance the wall clock only, leaving real paint and progress timers running.
  const start = Date.now()
  const at = (seconds) => page.clock.setFixedTime(new Date(start + seconds * 1000))
  const command = { task_id: 'scan', tool_use_id: 'scan-call', task_type: 'local_bash' }
  await at(0)
  await send({ type: 'user', message: { content: 'Inspect the project' } }, status('requesting'))
  await at(4)
  await send(
    {
      type: 'assistant',
      message: {
        id: 'command-timing',
        usage: { output_tokens: 195200 },
        content: [
          {
            type: 'tool_use',
            id: command.tool_use_id,
            name: 'Bash',
            input: { command: 'ls', description: 'Inspect directory for translated files' },
          },
        ],
      },
    },
    { type: 'system', subtype: 'task_started', ...command, is_backgrounded: false },
  )
  await tools.filter({ hasText: 'Inspect directory' }).waitFor()
  const progress = tools.locator('.progress')
  const timer = tools.locator('.command-time')
  await at(11.999)
  await progress.filter({ hasText: '195.2k tokens · 7s' }).waitFor()
  assert.equal(await timer.count(), 0)
  await at(12)
  await timer.filter({ hasText: /^8s$/ }).waitFor()
  await at(13)
  await timer.filter({ hasText: /^9s$/ }).waitFor()
  assert.equal(await tools.locator('.roll-window + .command-time + .progress').count(), 1)
  assert.match(await tools.textContent(), /translated files\s*9s\s*·\s*195\.2k tokens\s*·\s*9s/)
  async function checkClockGap() {
    const { gap, expected } = await tools.evaluate(async (el) => {
      const clock = el.querySelector('.command-time')
      await Promise.all(clock.getAnimations({ subtree: true }).map((animation) => animation.finished))
      // Measure the final ellipsis after ResizeObserver aligned the caption.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const label = el.querySelector('.label')
      const range = document.createRange()
      range.selectNodeContents(label)
      const [line, prefix] = range.getClientRects()
      const dots = document.createElement('span')
      dots.style.cssText = 'position:absolute;visibility:hidden'
      dots.textContent = '…'
      el.append(dots)
      const end = prefix ? prefix.right + dots.getBoundingClientRect().width : line.right
      dots.remove()
      return {
        gap: clock.getBoundingClientRect().left - end,
        expected: parseFloat(getComputedStyle(clock).fontSize) / 2,
      }
    })
    assert.ok(Math.abs(gap - expected) < 0.5, `Expected a ${expected}px timer gap, got ${gap}px`)
  }
  await checkClockGap()
  await checkSeparators(tools)
  await page.setViewportSize({ width: 420, height: 740 })
  await at(64)
  await timer.filter({ hasText: /^1m 0s$/ }).waitFor()
  assert.ok(
    await tools.evaluate((el) => {
      const label = el.querySelector('.label')
      return (
        label.scrollWidth > label.clientWidth &&
        getComputedStyle(label).textOverflow === 'ellipsis' &&
        el.scrollWidth <= el.clientWidth + 1 &&
        el.offsetHeight < 26 &&
        ['.command-time', '.progress'].every((selector) => {
          const node = el.querySelector(selector)
          return node.clientWidth >= node.scrollWidth && node.offsetHeight <= 22
        })
      )
    }),
    'The command text must truncate before either timer',
  )
  for (const width of [420, 415, 320]) {
    await page.setViewportSize({ width, height: 740 })
    await checkClockGap()
  }
  await page.setViewportSize({ width: 1050, height: 740 })
  async function checkProgress(seconds, waiting = false, origin = 4) {
    await at(seconds)
    const duration = seconds - origin
    const elapsed = Math.floor(duration / 60) + 'm ' + (duration % 60) + 's'
    await progress.filter({ hasText: elapsed }).waitFor({ timeout: 3000 })
    assert.equal(await progress.locator('.response-wait').count(), Number(waiting))
    assert.doesNotMatch(await progress.textContent(), /No output|idle/)
    if (waiting) {
      assert.match(await tools.innerText(), /Inspect directory/)
      assert.equal(await progress.locator('.response-wait').innerText(), 'Waiting for a response · 10s')
      assert.match(await progress.getAttribute('title'), /No output for 10s/)
    }
  }
  await checkProgress(65)
  assert.equal(await timer.innerText(), '1m 1s')
  assert.doesNotMatch(await tools.innerText(), /Running/)
  await tools.click()
  const foreground = thread.getByRole('button', { name: 'View command output' })
  const shellTool = thread.locator('.tool[data-tool-name="Bash"]').last()
  const line = shellTool.locator('.line')
  assert.match(await line.innerText(), /^Bash\s*Inspect directory/)
  assert.equal(await line.getAttribute('aria-busy'), 'true')
  await line.click()
  await shellTool.locator('.body').waitFor({ state: 'attached' })
  assert.doesNotMatch(await shellTool.textContent(), /Running/)
  await foreground.click()
  assert.equal(
    await page.locator('#view-tasks [data-job="scan"] .job-output').innerText(),
    'Output for scan',
  )
  await send({ type: 'system', subtype: 'task_notification', ...command, status: 'completed' })
  await foreground.waitFor({ state: 'detached' })
  assert.equal(await line.getAttribute('aria-busy'), null)
  await timer.waitFor({ state: 'detached' })
  await checkProgress(66)
  await send({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: command.tool_use_id, content: 'Done' }] },
  })
  await checkProgress(74)
  await checkProgress(76, true)
  await checkSeparators(tools)
  await page.setViewportSize({ width: 420, height: 740 })
  for (const lang of ['zh', 'en']) {
    await setLanguage(lang)
    const wait = lang === 'zh' ? '等待回复 · 10s' : 'Waiting for a response · 10s'
    assert.equal(await progress.locator('.response-wait').innerText(), wait)
    assert.ok(await tools.locator('.glyph .tool-icon.coasting').isVisible())
    assert.ok(await tools.locator('.label').isVisible())
    assert.ok(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight < 26))
  }
  await page.setViewportSize({ width: 1280, height: 740 })
  await send({ ...status('compacting'), compact_output_chars: 0 })
  await tools.filter({ hasText: 'Compacting…' }).waitFor()
  assert.doesNotMatch(await progress.innerText(), /tokens/)
  await at(106)
  await send({ ...status('compacting'), compact_output_chars: 8687 })
  await progress.filter({ hasText: '2.2k tokens' }).waitFor()
  assert.match(await progress.getAttribute('title'), /Estimated token count/)
  await at(136)
  await send({ ...status('compacting'), compact_output_chars: 17493 })
  await progress.filter({ hasText: '4.4k tokens' }).waitFor()
  await checkProgress(140, false, 0)
  assert.match(await tools.textContent(), /Compacting…\s*·\s*4\.4k tokens\s*·\s*2m 20s/)
  await send(status('requesting'))
  await tools.filter({ hasText: 'Compacting…' }).waitFor({ state: 'hidden' })
  await checkProgress(149)
  assert.match(await progress.innerText(), /195\.2k tokens/)
  await checkProgress(150, true)

  // The request heartbeat normally comes a fraction of a second after Send.
  // Sample both sides of each rounded second without waiting for a real network stall.
  await send({ type: 'result', subtype: 'success', result: 'Done' })
  await at(160)
  await send({ type: 'user', message: { content: 'Another question' } }, status('requesting'))
  await at(160.3)
  await send(status('requesting'))
  const row = thread.locator('.status .progress')
  const widths = []
  for (const ms of [17100, 17600, 18100, 18600]) {
    await at(160 + ms / 1000)
    // Let one real timer tick at the fixed time, even for unchanged idle seconds.
    await page.waitForTimeout(560)
    const seconds = Math.floor((ms - 300) / 1000)
    assert.equal(
      await row.getAttribute('title'),
      Math.floor(ms / 1000) + 's\nNo output for ' + seconds + 's',
    )
    assert.equal(await row.innerText(), 'Waiting for a response · ' + seconds + 's')
    widths.push(await row.evaluate((el) => el.offsetWidth))
  }
  assert.equal(new Set(widths).size, 1, 'Elapsed time flickered between adjacent idle ticks')
  await page.setViewportSize({ width: 440, height: 740 })
  await send(status('tool_running'))
  await at(190)
  await row.filter({ hasText: 'Waiting for a response · 11s' }).waitFor({ timeout: 3000 })
  assert.equal(await row.getAttribute('title'), '30s\nNo output for 11s')
  await send({ type: 'system', subtype: 'api_retry', attempt: 1, error_status: 429 })
  await thread.locator('.status').filter({ hasText: 'Retrying 1 429 Rate limited' }).waitFor()
  assert.equal(await row.getAttribute('title'), '30s')

  // Calls without a shell task use the same slot. Parallel calls retain
  // their own start times when the visible caption switches back.
  const callTool = (id, name, input = {}) => ({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name, input }] },
  })
  const finishTool = (id, error = false) => ({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: error, content: 'Done' }] },
  })
  await send({ type: 'result', subtype: 'success', result: 'Done' })
  await at(200)
  await send({ type: 'user', message: { content: 'Look up the API' } }, status('requesting'))
  await at(203)
  await send(callTool('file', 'Read', { file_path: 'docs/api.md' }))
  await at(211)
  await timer.filter({ hasText: /^8s$/ }).waitFor()
  assert.match(await tools.textContent(), /Reading api.md\s*8s\s*·/)
  assert.equal(await timer.getAttribute('title'), 'Running for 8s')
  await send(callTool('remote', 'mcp__reference__lookup_api_documentation_for_latest_version'))
  await timer.waitFor({ state: 'detached' })
  await at(218.999)
  await progress.filter({ hasText: '15s' }).waitFor()
  assert.equal(await timer.count(), 0)
  await at(219)
  await timer.filter({ hasText: /^8s$/ }).waitFor()
  await setLanguage('zh')
  await page.setViewportSize({ width: 380, height: 740 })
  await tools.filter({ hasText: '正在调用' }).waitFor()
  assert.equal(await timer.getAttribute('title'), '已运行 8s')
  await checkClockGap()
  assert.ok(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight < 26))
  const sharedTimer = await timer.elementHandle()
  await send(finishTool('remote', true))
  await timer.filter({ hasText: /^16s$/ }).waitFor()
  assert.equal(await timer.count(), 1)
  assert.ok(await sharedTimer.evaluate((el) => el.isConnected && !el.inert))
  assert.match(await tools.textContent(), /正在读取 api.md\s*16s\s*·/)
  await send(finishTool('file'), callTool('edit', 'Edit', { file_path: 'src/api.ts' }))
  await timer.waitFor({ state: 'detached' })
  await at(245)
  await progress.filter({ hasText: '42s' }).waitFor()
  assert.equal(await timer.count(), 0)

  // Only execution after approval counts, even for a long permission prompt.
  await page.setViewportSize({ width: 1050, height: 740 })
  const input = { url: 'https://example.org' }
  await send(finishTool('edit'), callTool('web', 'WebFetch', input), {
    type: 'control_request',
    request_id: 'approval',
    request: { subtype: 'can_use_tool', tool_name: 'WebFetch', tool_use_id: 'web', input },
  })
  await at(285)
  await tools.filter({ hasText: '等待你的选择' }).waitFor()
  assert.equal(await timer.count(), 0)
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.send = async () => {}
    await app.reply(app.approvals[0], true)
  })
  await at(292)
  await progress.filter({ hasText: '1m 29s' }).waitFor()
  assert.equal(await timer.count(), 0)
  await at(293)
  await timer.filter({ hasText: /^8s$/ }).waitFor()
  assert.match(await tools.textContent(), /正在访问 example.org\s*8s\s*·/)
  await send(finishTool('web', true))
  await timer.waitFor({ state: 'detached' })
  await tools.locator('[data-tool="WebFetch"]:not(.active)').waitFor()

  // A compact with no CLI output samples must not show the previous reply's usage.
  await send({ type: 'result', subtype: 'success', result: 'Done' })
  await page.setViewportSize({ width: 380, height: 740 })
  await send(
    { type: 'user', message: { content: '/compact' } },
    status('requesting'),
    status('compacting'),
  )
  await at(323)
  await row.filter({ hasText: '30s' }).waitFor()
  assert.equal(await row.getAttribute('title'), '30s')
  await send({ ...status('compacting'), compact_output_chars: 8687 })
  await row.filter({ hasText: '2.2k tokens · 30s' }).waitFor()
  await checkSeparators(thread.locator('.status'))
  assert.match(
    await thread.locator('.status').textContent(),
    /正在压缩上下文…\s*·\s*2\.2k tokens\s*·\s*30s/,
  )
  await send({
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'manual', pre_tokens: 74029, post_tokens: 10494 },
  })
  await thread
    .locator('.notice')
    .filter({ hasText: /^上下文已压缩$/ })
    .waitFor()
  await setLanguage('en')
  await thread
    .locator('.notice')
    .filter({ hasText: /^Context compacted$/ })
    .waitFor()
  // A local command can arrive just as the preceding answer finishes. It
  // should look like the compact notice, without replacing that answer.
  const output = 'Auto-compact window for ccs-claude-deepseek--deepseek-flash set to 300k tokens'
  await send(
    { type: 'result', subtype: 'success', result: '' },
    { type: 'user', timestamp: stamp(0), message: { content: 'Check the build' } },
    { type: 'assistant', timestamp: stamp(1000), message: { content: [calls[0]] } },
    { type: 'assistant', timestamp: stamp(5000), message: { content: 'Build passed.' } },
    { type: 'user', priority: 'next', message: { content: '/autocompact 300k' } },
    { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: output }] } },
    { type: 'result', subtype: 'success', result: output, num_turns: 0, duration_ms: 400000 },
  )
  const notice = thread.locator('.notice').filter({ hasText: output })
  await notice.waitFor()
  await thread.locator('.process + article .prose').filter({ hasText: 'Build passed.' }).waitFor()
  assert.equal(await thread.getByText(output, { exact: true }).count(), 1)
  const style = (el) => [getComputedStyle(el).color, getComputedStyle(el).fontSize]
  assert.deepEqual(
    await notice.evaluate(style),
    await thread.locator('.notice').filter({ hasText: 'Context compacted' }).evaluate(style),
  )
  assert.ok(await notice.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  // Hold the CLI handshake open. Continue must use the same thinking line
  // and animated mark before and after initialization, with no extra bubble.
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.id = 'interrupted'
    app.side = ''
    app.status = 'off'
    app.events = [
      { type: 'user', uuid: 'prompt', message: { content: 'Read it' } },
      { type: 'ccg_notice', text: 'Interrupted', ccgInterrupted: true },
    ]
    app.checkpoints = [{ id: 'prompt', title: 'Read it' }]
    app.connect = async (next) => {
      app.status = 'starting'
      window.connected = () => {
        app.status = 'ready'
        next()
      }
    }
  })
  await page.locator('.bar .continue').click()
  const thinking = thread.locator('.status:not([inert])')
  assert.equal((await thinking.innerText()).trim(), 'Thinking…')
  const mark = await thinking.locator('.glyph img').elementHandle()
  await setLanguage('zh')
  assert.equal((await thinking.innerText()).trim(), '正在思考…')
  await page.evaluate(() => window.connected())
  assert.equal((await thinking.innerText()).trim(), '正在思考…')
  assert.ok(await mark.evaluate((node) => node.isConnected))
  assert.equal(await thread.locator('article.user').count(), 1)
  await send(callTool('resume', 'Read', { file_path: 'resume.md' }))
  await tools.filter({ hasText: 'resume.md' }).waitFor()
  await thinking.waitFor({ state: 'detached' })

  // A long subagent report must not push its activity control below the fold.
  await page.setViewportSize({ width: 1170, height: 720 })
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    const key = 'agent-report'
    const output = '核对完成。\n\n' + '记录已归档。\n\n'.repeat(28)
    const row = {
      key,
      title: '核对参考资料',
      prompt: '核对资料，整理运行记录。',
      status: 'completed',
      toolCount: 114,
      output,
      events: [
        { type: 'assistant', message: { content: [{ type: 'text', text: '检查记录中' }] } },
        { type: 'assistant', message: { content: [{ type: 'text', text: output }] } },
      ],
    }
    app.subtasks.set(key, { id: key, running: false, approvals: [], row })
    app.openAgent(key)
  })
  const detail = page.locator('.agents .detail')
  const agentActivity = detail.locator(':scope > .disclosure')
  await detail.locator(':scope > .disclosure + .answer').waitFor()
  assert.equal(await agentActivity.getAttribute('aria-expanded'), 'false')
  assert.match(await agentActivity.innerText(), /114/)
  assert.ok(await detail.evaluate((el) => el.scrollTop === 0 && el.scrollHeight > el.clientHeight))
  const agentReport = await detail.locator(':scope > .answer').elementHandle()
  await agentActivity.click()
  await detail.locator(':scope > .disclosure + .activity + .answer').waitFor()
  await settleDisclosure(detail.locator(':scope > .activity'))
  await detail.locator('.activity').getByText('检查记录中').hover()
  await detail.locator('.activity .reply-copy [data-copy]').hover()
  await detail.locator('.activity .reply-copy [data-copy-image]').hover()
  await detail.getByText('核对完成。').hover()
  await detail.locator('.answer > .reply-copy [data-copy]').hover()
  await detail.locator('.answer > .reply-copy [data-copy-image]').hover()
  assert.equal(await detail.getByText('核对完成。').count(), 1)
  await agentActivity.click()
  await detail.locator(':scope > .activity').waitFor({ state: 'detached' })
  assert.ok(await agentReport.evaluate((el) => el.isConnected))
  assert.deepEqual(errors, [])
  console.log('Activity transitions, narrow layout, background wake-up, tool and idle timing passed')
} finally {
  await browser?.close()
  await server.close()
}
