<script lang="ts">
  import { onMount } from 'svelte'
  import { disclose, showMark } from './motion'
  import Greeting from './Greeting.svelte'
  import RunIcon from './RunIcon.svelte'
  import { MessageSquare, ChevronRight, FolderOpen } from 'lucide-svelte'
  import { ui, desktop, t } from './session.svelte'
  const app = $derived(ui.app)
  import { basename, normalize } from './claude'
  import { archivedSessions } from './historyPreferences'
  import mark from './claude-logo.svg'
  const landing = $derived(app.view === 'history')
  const all = $derived(app.allSessions.filter((s) => !archivedSessions.has(s.id)))
  const local = $derived(
    landing
      ? app.sessions.filter((s) => !archivedSessions.has(s.id))
      : all.filter((s) => normalize(s.cwd) === normalize(app.cwd)),
  )
  const global = $derived(landing ? !app.scope : local.length === 0)
  const rows = $derived((global ? all : local).slice(0, 3))
  const emptyHome = $derived(landing && global && !app.sessions.length)
  // Wait for the first history result, then keep the greeting mounted through refreshes.
  let historyReady = $state(false)
  $effect(() => {
    if (!app.booting && !app.historyLoading) historyReady = true
  })
  function stamp(u: number) {
    const diff = Math.max(0, Date.now() - u),
      min = Math.floor(diff / 60000),
      h = Math.floor(min / 60)
    if (min < 1) return t('刚刚', 'Now')
    if (h < 1) return min + t(' 分钟前', 'm ago')
    if (h < 24) return h + t(' 小时前', 'h ago')
    const date = new Date(u)
    return date.toLocaleDateString(app.lang === 'zh' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    })
  }
  onMount(() => {
    if (desktop && !landing && !app.historyLoading && !ui.retiring) void app.refresh()
  })
</script>

<div class="center">
  {#if !app.booting && (!emptyHome || historyReady)}
    <img src={mark} alt="CCG" use:showMark />
  {/if}
  {#if rows.length}
    <div class="recent" out:disclose={!ui.retiring}>
      <div class="row head">
        {t('最近会话', 'Recent chats')}
        <div class="spacer"></div>
        {#if !app.historyOpen}<button
            onclick={() => app.history(landing ? app.scope : global ? '' : app.cwd)}
          >
            {t('查看全部', 'View all')}<ChevronRight size={13} />
          </button>{/if}
      </div>
      {#each rows as s (s.id)}
        {@const removing = ui.removing(s.id)}
        <button
          class="recent-item"
          data-session-id={s.id}
          transition:disclose={!ui.retiring}
          aria-busy={removing || undefined}
          inert={removing}
          aria-disabled={app.loading}
          title={s.title + '\n' + s.cwd}
          onclick={() => app.choose(s)}
        >
          <MessageSquare size={15} />
          <span class="ellipsis">{s.title || t('未命名会话', 'Untitled')}</span>
          {#if global}<small class="ellipsis">{basename(s.cwd)}</small>{/if}
          {#if removing}
            <RunIcon state="running" label={t('正在移到回收站', 'Moving to Recycle Bin')} />
          {:else}
            <time>{stamp(s.updated)}</time>
          {/if}
        </button>
      {/each}
    </div>
  {:else if emptyHome && historyReady}
    <Greeting text={t('很高兴认识你！', 'Nice to meet you!')} />
  {/if}
  {#if landing && app.scope}
    <button class="open-project" onclick={() => app.enter(app.scope)}>
      <FolderOpen size={15} />{t('在当前项目新建会话', 'New chat in this project')}
    </button>
  {/if}
</div>

<style>
  .center {
    margin: auto;
    display: flex;
    align-items: center;
    flex-direction: column;
    width: min(468px, 88%);
    padding: 20px 0 16px;
    --gap: clamp(28px, 5vh, 48px);
  }
  /* Include spacing in the section's slide when the last chat leaves. */
  .center > :not(:first-child) {
    margin-top: var(--gap);
  }
  img {
    width: 48px;
    height: 48px;
    user-select: none;
    -webkit-user-drag: none;
  }
  .recent {
    width: 100%;
  }
  .center > .open-project {
    color: var(--muted);
    font-size: 13px;
    padding: 6px 10px;
  }
  .head {
    padding: 0 8px 7px 12px;
    font-size: 12.5px;
    color: var(--muted);
    font-weight: 500;
  }
  .head button {
    color: var(--subtle);
    padding: 3px 4px 3px 8px;
    gap: 2px;
    font-size: 12px;
    font-weight: 400;
  }
  .head button:hover {
    background: none;
    color: var(--ink);
  }
  .recent-item {
    position: relative;
    width: 100%;
    height: 39px;
    justify-content: flex-start;
    padding: 0 12px;
    gap: 12px;
    border-radius: 11px;
    font-size: 14px;
  }
  .recent-item :global(svg) {
    color: var(--subtle);
  }
  .recent-item span {
    flex: 1;
    text-align: left;
  }
  .recent-item small {
    color: var(--muted);
    max-width: 24%;
    font-size: 12px;
  }
  time {
    font-size: 12.5px;
    color: var(--subtle);
    font-variant-numeric: tabular-nums;
  }
  @media (max-height: 620px) {
    .center {
      --gap: 12px;
      padding: 6px 0;
    }
    img {
      width: 40px;
      height: 40px;
    }
    .recent-item {
      height: 36px;
    }
  }
</style>
