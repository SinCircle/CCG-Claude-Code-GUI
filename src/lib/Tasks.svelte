<script lang="ts">
  import { tick } from 'svelte'
  import { cubicOut } from 'svelte/easing'
  import { fade } from 'svelte/transition'
  import { afterDisclosure, disclose } from './motion'
  import { Activity, ListChecks, ChevronRight, ListTodo } from 'lucide-svelte'
  import BackgroundCommandIcon from './BackgroundCommandIcon.svelte'
  import StopAction from './StopAction.svelte'
  import Segmented from './Segmented.svelte'
  import RunIcon, { runLabel } from './RunIcon.svelte'
  import CommandBlock from './fold/CommandBlock.svelte'
  import { ui, t } from './session.svelte'
  import type { Job } from './jobs'
  import PreviewFrame from './fold/PreviewFrame.svelte'
  import JobOutput from './JobOutput.svelte'
  import TaskMetrics from './TaskMetrics.svelte'
  import SideHeading from './SideHeading.svelte'
  import RowIndicator from './RowIndicator.svelte'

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
  const readingHistory = $derived(ended.some((job) => job.id === open))
  const expandedHistory = $derived(readingHistory || (showEnded ?? !current.length))
  function toggleHistory() {
    showEnded = !expandedHistory
    if (readingHistory) selected = ''
  }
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
  // The scroll range can end at the title until its output unfolds. Keep an
  // explicit jump aligned as the row grows, unless the reader moves away.
  let jump = $state.raw<{ row: HTMLElement; top: number }>()
  $effect(() => {
    const target = jump
    if (!target) return
    if (!active || target.row.dataset.job !== open) {
      jump = undefined
      return
    }
    const align = () => {
      if (jump !== target || !target.row.isConnected || scroll.scrollTop !== target.top)
        return observer.disconnect()
      scroll.scrollTop = target.row.offsetTop - 50
      target.top = scroll.scrollTop
    }
    const observer = new ResizeObserver(align)
    observer.observe(target.row)
    // Expanding history moves the row even when the output hasn't changed.
    if (readingHistory) afterDisclosure(align)
    return () => observer.disconnect()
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
      if (row && request.id) {
        jump = { row, top: scroll.scrollTop }
        return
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
        ? t('命令', 'Command')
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
      aria-label={title + ' · ' + runLabel(job.state, app.lang)}
      aria-expanded={expandable ? expanded : undefined}
      onclick={() => {
        selected = expanded ? '' : job.id
        showCommand = false
        if (!monitor) app.taskSection = job.shell ? 'commands' : 'tasks'
      }}
    >
      <RowIndicator pinned={expanded}><Icon size={15} /></RowIndicator>
      <span class="title" {title}>{title}</span>
      <TaskMetrics task={app.tasks[job.id]} />
      <RunIcon state={job.state} />
    </button>
    <PreviewFrame visible={expanded}>
      <div class="content">
        {#if summary}<p>{summary}</p>{/if}
        {#if hasOutput || job.command || canStop}
          <div class="actions">
            {#if job.command && hasOutput}
              <Segmented
                variant="views"
                label={t('任务详情', 'Task details')}
                value={commandView ? 'command' : 'output'}
                options={[
                  { value: 'output', label: t('输出', 'Output') },
                  { value: 'command', label: t('命令', 'Command') },
                ]}
                onchange={(next) => (showCommand = next === 'command')}
              />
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
              <CommandBlock command={job.command} lang={app.lang} />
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
    <div transition:disclose>
      <SideHeading
        section="tasks"
        title={t('任务清单', 'Checklist')}
        count={complete + ' / ' + items.length}
      />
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
        aria-label={done ? runLabel('completed', app.lang) : undefined}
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
        <RunIcon state={done ? 'completed' : working ? 'running' : 'queued'} />
      </div>
    {/each}
  {/if}
  {#each rows as row, index (typeof row === 'string' ? row : JSON.stringify([row.id, row.run]))}
    {@const separated = !!(index || items.length)}
    <div
      class="job-line"
      transition:disclose
      class:past={typeof row !== 'string' && row.state !== 'running' && row.state !== 'paused'}
    >
      {#if row === 'tasks'}
        <SideHeading
          section="tasks"
          title={t('后台任务', 'Background tasks')}
          count={others.length}
          {separated}
        />
      {:else if row === 'commands'}
        <SideHeading
          section={monitor ? 'monitor' : 'commands'}
          title={monitor
            ? t('监控', 'Monitors')
            : commands.every((job) => job.background)
              ? t('后台命令', 'Background commands')
              : t('命令', 'Commands')}
          count={commands.length}
          {separated}
        />
      {:else if row === 'history'}
        <SideHeading
          title={runLabel('history', app.lang)}
          count={ended.length}
          {separated}
          expanded={expandedHistory}
          ontoggle={toggleHistory}
        />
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
    --indicator-width: 15px;
    border-radius: 7px;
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
  .actions {
    color: var(--muted);
    font-size: 12px;
  }
  .owner {
    margin-left: 7px;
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
  .actions {
    display: flex;
    align-items: center;
    gap: 3px;
    min-height: 30px;
    flex-wrap: wrap;
  }
  .source {
    --command-max-height: 42vh;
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
</style>
