<script lang="ts">
  import RunIcon from './RunIcon.svelte'
  import { Activity, ListChecks, ChevronRight } from 'lucide-svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import type { Job } from './jobs'
  import JobOutput from './JobOutput.svelte'

  let { monitor, jobs }: { monitor: boolean; jobs: Job[] } = $props()
  const items = $derived(monitor ? [] : app.checklist)
  const complete = $derived(items.filter((item) => item.status === 'completed').length)
  const active = $derived(app.side === (monitor ? 'monitor' : 'tasks'))
  let selected = $state<string>()
  const open = $derived(selected ?? (monitor ? jobs[0]?.id : ''))
  let confirm = $state('')
  let stopping = $state('')
  const labels = $derived({
    running: t('运行中', 'Running'),
    paused: t('已暂停', 'Paused'),
    stopped: t('已停止', 'Stopped'),
    completed: t('已完成', 'Completed'),
    history: t('历史记录', 'History'),
  })
  $effect(() => {
    if (!active) confirm = ''
  })
  async function stop(job: Job) {
    if (!job.live || stopping || app.status !== 'ready') return
    if (confirm !== job.id) {
      confirm = job.id
      return
    }
    confirm = ''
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

<div class="jobs">
  {#if items.length}
    <div class="heading">
      {t('任务清单', 'Checklist')}<span>{complete} / {items.length}</span>
    </div>
    {#each items as item (item.id)}
      {@const done = item.status === 'completed'}
      {@const current = item.status === 'in_progress'}
      <div
        class="todo"
        class:done
        class:current
        role="group"
        aria-label={done ? labels.completed : undefined}
      >
        <div>
          {#if item.description && item.description !== item.subject}
            <details>
              <summary class="side-row">{item.subject}</summary>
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
        {#if !done}
          <RunIcon
            state={current ? 'running' : 'queued'}
            label={current ? t('进行中', 'In progress') : t('待处理', 'Pending')}
          />
        {/if}
      </div>
    {/each}
  {/if}
  {#if jobs.length && !monitor}
    <div class="heading">{t('后台任务', 'Background tasks')}</div>
  {/if}
  {#each jobs as job (job.id + '/' + (job.run || ''))}
    {@const running = job.state === 'running'}
    {@const title = job.title || (monitor ? t('监控', 'Monitor') : t('后台任务', 'Background task'))}
    {@const canStop = job.live && app.status === 'ready' && (running || job.state === 'paused')}
    {@const command = job.command !== job.title ? job.command : ''}
    {@const summary = job.summary !== job.command ? job.summary : ''}
    {@const expandable = !!(job.shell || summary || command || canStop)}
    {@const expanded = expandable && open === job.id}
    <section>
      <button
        class="job side-row"
        disabled={!expandable}
        aria-label={title + ' · ' + labels[job.state]}
        aria-expanded={expandable ? expanded : undefined}
        onclick={() => {
          selected = expanded ? '' : job.id
          confirm = ''
        }}
      >
        <span class="title" class:command={!!job.command && job.command === job.title}>
          {title}
        </span>
        {#if running}
          <RunIcon state="running" label={labels.running} />
        {:else if job.state !== 'completed'}
          <span class="state">{labels[job.state]}</span>
        {/if}
      </button>
      {#if expanded}
        <div class="content">
          {#if summary}<p>{summary}</p>{/if}
          {#if job.shell}
            <JobOutput {job} {active} />
          {/if}
          {#if command || canStop}
            <div class="actions">
              {#if command}
                <details>
                  <summary class="side-row">
                    {t('查看命令', 'Command')}<span class="side-chevron">
                      <ChevronRight size={13} />
                    </span>
                  </summary>
                  <pre>{command}</pre>
                </details>
              {/if}
              {#if canStop}
                <div class="stop">
                  {#if confirm === job.id}
                    <button onclick={() => (confirm = '')}>{t('取消', 'Cancel')}</button>
                  {/if}
                  <button
                    class="job-stop"
                    class:danger-text={confirm === job.id}
                    disabled={!!stopping}
                    onclick={() => stop(job)}
                  >
                    {stopping === job.id
                      ? t('正在停止…', 'Stopping…')
                      : confirm === job.id
                        ? t('确认停止', 'Confirm stop')
                        : t('停止', 'Stop')}
                  </button>
                </div>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </section>
  {/each}
  {#if !items.length && !jobs.length}
    <div class="empty">
      {#if monitor}<Activity size={22} />{t('当前会话还没有监控', 'No monitors in this session')}
      {:else}<ListChecks size={22} />{t('当前会话还没有任务', 'No tasks in this session')}{/if}
    </div>
  {/if}
</div>

<style>
  .jobs {
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex: 1;
    padding: 10px 10px 20px;
    font-size: 13px;
    overflow: auto;
    scrollbar-gutter: stable;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
  }
  .empty {
    margin: auto;
    display: grid;
    justify-items: center;
    gap: 9px;
    color: var(--muted);
  }
  .heading {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    color: var(--muted);
    padding: 8px 9px 6px;
    font-variant-numeric: tabular-nums;
  }
  .todo + .heading {
    margin-top: 16px;
  }
  .todo,
  .job {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 8px 9px;
    line-height: 20px;
    text-align: start;
    white-space: normal;
    width: 100%;
  }
  .done {
    color: var(--muted);
  }
  .current,
  .title {
    font-weight: 500;
  }
  .todo > div,
  .title {
    flex: 1;
    min-width: 0;
  }
  .title {
    color: var(--ink);
  }
  .title.command {
    font: 12.5px/20px var(--mono);
    white-space: pre-wrap;
    user-select: text;
  }
  .owner,
  .state,
  .actions {
    font-size: 12px;
    color: var(--muted);
  }
  .owner {
    margin-left: 7px;
  }
  .state {
    white-space: nowrap;
  }
  .job {
    color: var(--muted);
  }
  .content {
    padding: 0 9px 14px;
  }
  p {
    color: var(--muted);
    margin: 4px 0 8px;
    line-height: 1.6;
    white-space: pre-wrap;
    font-weight: 400;
  }
  summary {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 4px;
    padding: 3px 6px;
    margin: -3px -6px;
    border-radius: 6px;
    line-height: 20px;
    cursor: pointer;
    list-style: none;
    transition:
      background-color 130ms,
      color 130ms;
  }
  .actions {
    position: relative;
    min-height: 26px;
    margin-top: 6px;
  }
  .actions summary {
    width: fit-content;
    margin-block: 0;
  }
  .actions button:enabled:is(:hover, :focus-visible) {
    color: var(--ink);
    background: var(--hover);
  }
  pre {
    font: 12px/1.55 var(--mono);
    white-space: pre-wrap;
    margin: 6px 0;
  }
  .stop {
    position: absolute;
    top: 0;
    right: -6px;
  }
  .stop button {
    padding: 4px 7px;
  }
  .stop .danger-text {
    color: var(--red);
  }
</style>
