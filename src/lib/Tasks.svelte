<script lang="ts">
  import { tick } from 'svelte'
  import { cubicOut } from 'svelte/easing'
  import { fade } from 'svelte/transition'
  import { disclose } from './motion'
  import { Activity, ListChecks, ChevronRight, ListTodo } from 'lucide-svelte'
  import BackgroundCommandIcon from './BackgroundCommandIcon.svelte'
  import StopAction from './StopAction.svelte'
  import RunIcon from './RunIcon.svelte'
  import Copy from './fold/Copy.svelte'
  import { ui, t } from './session.svelte'
  import type { Job } from './jobs'
  import PreviewFrame from './fold/PreviewFrame.svelte'
  import JobOutput from './JobOutput.svelte'
  import TaskMetrics from './TaskMetrics.svelte'

  let { monitor, jobs }: { monitor: boolean; jobs: Job[] } = $props()
  const app = $derived(ui.app)
  const items = $derived(monitor ? [] : app.checklist)
  const complete = $derived(items.filter((item) => item.status === 'completed').length)
  const active = $derived(app.side === (monitor ? 'monitor' : 'tasks'))
  const current = $derived(jobs.filter((job) => job.state === 'running' || job.state === 'paused'))
  const commands = $derived(current.filter((job) => job.shell))
  const others = $derived(current.filter((job) => !job.shell))
  const ended = $derived(jobs.filter((job) => job.state !== 'running' && job.state !== 'paused'))
  let scroll: HTMLElement
  let selected = $state<string>()
  const open = $derived(selected ?? (monitor ? current[0]?.id || jobs[0]?.id : ''))
  let showEnded = $state<boolean>()
  const expandedHistory = $derived(showEnded ?? (!current.length || ended.some((j) => j.id === open)))
  // A finished task moves to history in the same keyed list. Keep its output,
  // selection and focus instead of mounting a second copy during the outro.
  const rows = $derived.by(() => {
    const entries: (Job | 'tasks' | 'commands' | 'history')[] = []
    if (others.length) entries.push('tasks', ...others)
    if (commands.length) entries.push('commands', ...commands)
    if (ended.length) entries.push('history')
    if (expandedHistory) entries.push(...ended)
    return entries
  })
  function reveal(node: HTMLElement) {
    const instant = document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches
    return fade(node, { duration: instant ? 0 : 185, easing: cubicOut })
  }
  // A row retained across two groups can cross an existing history heading
  // without receiving an intro. Compensate just that displacement, leaving
  // ordinary inserts/removals to the height transition.
  const placement = $derived(JSON.stringify(rows.map((row) => (typeof row === 'string' ? row : row.id))))
  $effect.pre(() => {
    void placement
    if (!active || !scroll || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches)
      return
    const positions = Array.from(scroll.querySelectorAll<HTMLElement>('section[data-job]'), (node) => ({
      node,
      history: node.parentElement!.classList.contains('past'),
      top: node.getBoundingClientRect().top,
    }))
    let stale = false
    void tick().then(() => {
      if (stale) return
      for (const { node, top, history } of positions) {
        if (!node.isConnected || history === node.parentElement!.classList.contains('past')) continue
        const dy = top - node.getBoundingClientRect().top
        if (Math.abs(dy) > 1)
          node.animate([{ translate: '0 ' + dy + 'px' }, { translate: '0 0' }], {
            duration: 185,
            easing: 'cubic-bezier(.22,.72,.2,1)',
          })
      }
    })
    return () => {
      stale = true
    }
  })
  let showCommand = $state(false)
  let stopping = $state('')
  const labels = $derived({
    running: t('运行中', 'Running'),
    paused: t('已暂停', 'Paused'),
    stopped: t('已停止', 'Stopped'),
    completed: t('已完成', 'Completed'),
    history: t('历史记录', 'History'),
  })
  $effect(() => {
    const request = app.taskRequest
    if (!active || !request || monitor !== (request.section === 'monitor')) return
    app.taskRequest = undefined
    if (request.id) {
      selected = request.id
      showCommand = false
    }
    void tick().then(() => {
      if (!active || !scroll) return
      const heading = scroll?.querySelector<HTMLElement>('[data-section="' + request.section + '"]')
      const row = request.checklistId
        ? scroll.querySelector<HTMLElement>('[data-checklist="' + CSS.escape(request.checklistId) + '"]')
        : request.id && scroll.querySelector<HTMLElement>('[data-job="' + CSS.escape(request.id) + '"]')
      if (row && request.checklistId) {
        const detail = row.querySelector('details')
        if (detail) detail.open = true
        const focus = row.querySelector('summary') || row
        focus.focus({ preventScroll: true })
      }
      const target = row || heading
      if (target)
        scroll.scrollTop +=
          target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - (row ? 50 : 16)
    })
  })
  async function stop(job: Job) {
    if (!job.live || stopping || app.status !== 'ready') return
    stopping = job.id
    try {
      await app.control({ subtype: 'stop_task', task_id: job.id })
    } catch {
      app.fail(t('无法停止，请检查任务状态。', 'Unable to stop. Check the task status.'))
    } finally {
      stopping = ''
    }
  }
</script>

{#snippet jobRow(job: Job)}
  {@const running = job.state === 'running'}
  {@const Icon = job.monitor ? Activity : job.shell ? BackgroundCommandIcon : ListTodo}
  {@const title =
    (job.title !== job.command && job.title) ||
    (monitor
      ? t('监控', 'Monitor')
      : job.shell
        ? t('后台命令', 'Background command')
        : t('后台任务', 'Background task'))}
  {@const canStop = job.live && app.status === 'ready' && (running || job.state === 'paused')}
  {@const summary =
    job.summary !== job.command && job.summary !== title && job.summary !== job.output
      ? job.summary
      : ''}
  {@const hasOutput = job.shell && (job.live || !!job.output)}
  {@const expandable = !!(hasOutput || summary || job.command || canStop)}
  {@const expanded = expandable && open === job.id}
  {@const commandView = job.command && (showCommand || !hasOutput)}
  <section data-job={job.id}>
    <button
      class="job side-row"
      disabled={!expandable}
      aria-label={title + ' · ' + labels[job.state]}
      aria-expanded={expandable ? expanded : undefined}
      onclick={() => {
        selected = expanded ? '' : job.id
        showCommand = false
        if (!monitor) app.taskSection = job.shell ? 'commands' : 'tasks'
      }}
    >
      <span class="glyph">
        <Icon size={15} />
        {#if expandable}<span class="marker"><ChevronRight size={14} /></span>{/if}
      </span>
      <span class="title" {title}>{title}</span>
      <TaskMetrics task={app.tasks[job.id]} />
      {#if running}<RunIcon state="running" label={labels.running} />
      {:else if job.state === 'paused' || job.state === 'stopped'}<span class="state">
          {labels[job.state]}
        </span>{/if}
    </button>
    <PreviewFrame visible={expanded}>
      <div class="content">
        {#if summary}<p>{summary}</p>{/if}
        {#if hasOutput || job.command || canStop}
          <div class="actions">
            {#if job.command && hasOutput}
              <button aria-pressed={!commandView} onclick={() => (showCommand = false)}>
                {t('输出', 'Output')}
              </button>
              <button aria-pressed={!!commandView} onclick={() => (showCommand = true)}>
                {t('命令', 'Command')}
              </button>
            {:else if job.command || hasOutput}
              <span>{job.command ? t('命令', 'Command') : t('输出', 'Output')}</span>
            {/if}
            {#if canStop}
              <StopAction
                id={job.id}
                active={active && expanded}
                {stopping}
                kind="job-stop"
                question={t('停止此任务？', 'Stop this task?')}
                onstop={() => stop(job)}
              />
            {/if}
          </div>
          {#if commandView && job.command}
            <div class="source">
              <pre>{job.command}</pre>
              <span class="copy"><Copy text={job.command} lang={app.lang} /></span>
            </div>
          {/if}
          {#if hasOutput}
            <div class="output" hidden={!!commandView}>
              <JobOutput {job} active={active && !commandView} />
            </div>
          {/if}
        {/if}
      </div>
    </PreviewFrame>
  </section>
{/snippet}

<div class="jobs" bind:this={scroll}>
  {#if items.length}
    <div class="heading" data-section="tasks" transition:disclose>
      {t('任务清单', 'Checklist')}<span>{complete} / {items.length}</span>
    </div>
    {#each items as item (item.id)}
      {@const done = item.status === 'completed'}
      {@const working = item.status === 'in_progress'}
      <div
        class="todo"
        transition:disclose
        data-checklist={item.id}
        tabindex="-1"
        class:done
        class:working
        role="group"
        aria-label={done ? labels.completed : undefined}
      >
        <div>
          {#if item.description && item.description !== item.subject}
            <details>
              <summary class="side-row">
                <span class="side-chevron"><ChevronRight size={13} /></span>{item.subject}
              </summary>
              <p>{item.description}</p>
            </details>
          {:else}{item.subject}{/if}
          {#if item.owner}<span class="owner">{item.owner}</span>{/if}
          {#if !done && item.blockedBy?.length}
            <p>
              {t('等待完成', 'Waiting for')}
              {item.blockedBy
                .map((id) => items.find((i) => i.id === id)?.subject || '#' + id)
                .join(' · ')}
            </p>
          {/if}
        </div>
        {#if working || done}<TaskMetrics task={item} />{/if}
        {#if !done}<RunIcon
            state={working ? 'running' : 'queued'}
            label={working ? labels.running : t('待处理', 'Pending')}
          />{/if}
      </div>
    {/each}
  {/if}
  {#each rows as row, index (typeof row === 'string' ? row : JSON.stringify([row.id, row.run]))}
    <div
      class="job-line"
      transition:disclose
      class:separated={typeof row === 'string' && !!(index || items.length)}
      class:past={typeof row !== 'string' && row.state !== 'running' && row.state !== 'paused'}
    >
      {#if row === 'tasks'}
        <div class="heading" data-section="tasks">
          {t('后台任务', 'Background tasks')}<span>{others.length}</span>
        </div>
      {:else if row === 'commands'}
        <div class="heading" data-section="commands">
          {monitor ? t('监控', 'Monitors') : t('后台命令', 'Background commands')}<span>
            {commands.length}
          </span>
        </div>
      {:else if row === 'history'}
        <button
          class="heading archive side-row"
          aria-expanded={expandedHistory}
          onclick={() => (showEnded = !expandedHistory)}
        >
          <span class="side-chevron"><ChevronRight size={13} /></span>
          {t('历史记录', 'History')}<span>{ended.length}</span>
        </button>
      {:else}
        {@render jobRow(row)}
      {/if}
    </div>
  {/each}
  {#if !items.length && !jobs.length}
    <div class="empty" transition:reveal>
      {#if monitor}<Activity size={22} />{t('当前会话还没有监控', 'No monitors in this session')}
      {:else}<ListChecks size={22} />{t('当前会话还没有任务', 'No tasks in this session')}{/if}
    </div>
  {/if}
</div>

<style>
  .jobs {
    position: relative;
    min-height: 0;
    flex: 1;
    padding: 16px max(12px, (100% - var(--width)) / 2) 24px;
    font: var(--ui-font);
    overflow: auto;
    scrollbar-gutter: stable;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
  }
  .job-line {
    display: flow-root;
    transition: padding-top 185ms var(--ease-out);
  }
  .empty {
    position: absolute;
    inset: 0;
    pointer-events: none;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 9px;
    color: var(--muted);
  }
  .heading {
    display: flex;
    align-items: center;
    font-size: 12px;
    font-weight: var(--heading-weight);
    color: var(--muted);
    padding: 4px 8px;
    line-height: 20px;
    margin-bottom: 4px;
    font-variant-numeric: tabular-nums;
  }
  .heading > span:last-child {
    margin-left: auto;
    font-weight: 400;
  }
  .separated {
    padding-top: 16px;
  }
  .archive {
    width: 100%;
    gap: 6px;
    transition:
      padding-top 185ms var(--ease-out),
      border-color 150ms var(--ease-out),
      background-color 130ms var(--ease-out);
  }
  .separated .archive {
    border-top: 1px solid var(--line);
    border-radius: 0;
    padding-top: 12px;
  }
  .todo,
  .job {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 7px 8px;
    line-height: 20px;
    text-align: left;
    white-space: normal;
    width: 100%;
    font-weight: 400;
  }
  .job {
    border-radius: 7px;
  }
  .glyph {
    display: grid;
    height: 20px;
    color: var(--muted);
    place-items: center;
  }
  .glyph > :global(svg),
  .marker {
    grid-area: 1 / 1;
    transition:
      opacity 140ms var(--ease-out),
      transform 180ms var(--ease-out);
  }
  .marker {
    display: flex;
    opacity: 0;
  }
  .job:enabled:is(:hover, :focus-visible, [aria-expanded='true']) .glyph > :global(svg) {
    opacity: 0;
  }
  .job:enabled:is(:hover, :focus-visible, [aria-expanded='true']) .marker {
    opacity: 1;
  }
  .job[aria-expanded='true'] .marker {
    transform: rotate(90deg);
  }
  .done,
  .past .job {
    color: var(--muted);
  }
  .working,
  .job[aria-expanded='true'] .title {
    color: var(--ink);
    font-weight: 500;
  }
  .job[aria-expanded='true'] {
    background: color-mix(in srgb, var(--hover) 68%, transparent);
  }
  .todo > div,
  .title {
    flex: 1;
    min-width: 0;
  }
  .todo {
    padding-left: 31px;
  }
  .todo summary {
    margin-left: -26px;
  }
  .job[aria-expanded='false'] .title {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .owner,
  .state,
  .actions {
    color: var(--muted);
    font-size: 12px;
  }
  .owner {
    margin-left: 7px;
  }
  .state {
    white-space: nowrap;
  }
  .content {
    border-left: 1px solid var(--line);
    margin: 4px 8px 12px 15px;
    padding: 0 0 0 15px;
  }
  p {
    color: var(--muted);
    margin: 5px 0;
    line-height: 1.6;
    white-space: pre-wrap;
    font-weight: 400;
  }
  summary {
    display: flex;
    gap: 6px;
    padding: 3px 6px;
    margin: -3px -6px;
    border-radius: 6px;
    cursor: pointer;
    list-style: none;
  }
  .heading > span:last-child {
    min-width: 16px;
    text-align: center;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 3px;
    min-height: 30px;
    flex-wrap: wrap;
  }
  .actions button {
    color: var(--muted);
    padding: 3px 7px;
    line-height: 18px;
    gap: 5px;
    border-radius: 6px;
  }
  .actions button:first-child {
    margin-left: -6px;
  }
  .actions button[aria-pressed='true'],
  .actions button:enabled:is(:hover, :focus-visible) {
    color: var(--ink);
    background: var(--hover);
  }
  .source {
    position: relative;
  }
  .copy {
    position: absolute;
    right: 4px;
    top: 4px;
    opacity: 0;
  }
  .source:is(:hover, :focus-within) .copy {
    opacity: 1;
  }
  .source,
  .output:not([hidden]) {
    animation: appear 160ms var(--ease-out);
  }
  @media (prefers-reduced-motion: no-preference) {
    details::details-content {
      interpolate-size: allow-keywords;
      height: 0;
      opacity: 0;
      overflow: clip;
      transition:
        height 185ms var(--ease-out),
        opacity 155ms var(--ease-out),
        content-visibility 185ms allow-discrete;
    }
    details[open]::details-content {
      height: auto;
      opacity: 1;
    }
  }
  pre {
    font: 12px/1.6 var(--mono);
    user-select: text;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    overflow: auto;
    max-height: 42vh;
    background: color-mix(in srgb, var(--hover) 68%, transparent);
    padding: 9px 32px 9px 11px;
    border-radius: 8px;
    margin: 3px 0;
  }
</style>
