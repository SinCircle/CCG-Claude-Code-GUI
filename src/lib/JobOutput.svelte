<script lang="ts">
  import { tick } from 'svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import type { Job } from './jobs'
  let { job, active }: { job: Job; active: boolean } = $props()
  let output = $state('')
  let truncated = $state(false)
  let issue = $state(false)
  let retry = $state(0)
  let log = $state<HTMLElement>()
  const id = $derived(job.id)
  const available = $derived(job.live && active && app.status === 'ready')
  const running = $derived(job.state === 'running')
  // Fetch only the visible task, from the CLI owning this session. Do not
  // follow a path from a transcript. Finish with one read on completion.
  $effect(() => {
    if (!available) return
    const task_id = id
    const poll = running
    void retry
    let timer: number | undefined
    let stale = false
    async function load() {
      try {
        const res = await app.control({ subtype: 'get_task_output', task_id }, undefined, 8000)
        if (stale) return
        if (typeof res?.output !== 'string' || (res.task_id && res.task_id !== task_id))
          throw new Error()
        const pinned = !log || log.scrollHeight - log.clientHeight - log.scrollTop < 24
        output = res.output.replace(/\s*\[exited with code 0\]\s*$/, '').trimEnd()
        truncated = !!res.truncated
        issue = false
        if (pinned)
          await tick().then(() => {
            if (!stale && log) log.scrollTop = log.scrollHeight
          })
        if (!stale && poll) timer = window.setTimeout(load, 1200)
      } catch {
        if (!stale) issue = true
      }
    }
    void load()
    return () => {
      stale = true
      clearTimeout(timer)
    }
  })
</script>

{#if truncated}<p>{t('仅显示最近的输出', 'Showing recent output')}</p>{/if}
{#if output || job.output}
  <pre class="job-output" bind:this={log}>{output || job.output}</pre>
{:else if !issue}
  <p>{running ? t('等待输出…', 'Waiting for output…') : t('暂无输出', 'No output')}</p>
{/if}
{#if issue}
  <button onclick={() => retry++}>{t('无法读取输出，重试', 'Output unavailable. Retry')}</button>
{/if}

<style>
  pre {
    max-height: 48vh;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font: 12.5px/1.6 var(--mono);
    padding: 10px 12px;
    background: color-mix(in srgb, var(--hover) 68%, transparent);
    border-radius: 9px;
    margin: 4px 0;
    user-select: text;
  }
  p,
  button {
    color: var(--muted);
    font-size: 12px;
    margin: 5px 0;
  }
</style>
