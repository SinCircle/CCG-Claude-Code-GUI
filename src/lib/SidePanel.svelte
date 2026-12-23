<script lang="ts">
  import { basename } from './claude'
  import { tick } from 'svelte'
  import { panelSlide } from './motion'
  import { Maximize2, Minimize2, MessageCirclePlus, X } from 'lucide-svelte'
  import FileIcon from './FileIcon.svelte'
  import BackgroundCommandIcon from './BackgroundCommandIcon.svelte'
  import { ui, t, type SideTab } from './session.svelte'
  import { icons, labels as tabLabels } from './sideTabs'
  const app = $derived(ui.app)
  const labels = $derived({
    ...tabLabels(),
    document: basename(app.documentPath) || tabLabels().document,
  })
  const expandLabel = $derived(
    app.sideExpanded ? t('还原侧栏', 'Restore panel') : t('最大化侧栏', 'Maximize panel'),
  )
  const tabs = $derived(app.sideTabs)
  let panel = $state.raw<HTMLElement>()
  function focusTab(id: SideTab) {
    panel?.querySelector<HTMLButtonElement>('#tab-' + id)?.focus({ preventScroll: true })
  }
  async function select(id: SideTab, keyboard = false) {
    app.side = id
    await tick()
    if (keyboard) focusTab(id)
    else if (id === 'question')
      panel?.querySelector<HTMLTextAreaElement>('.side-chat textarea')?.focus({ preventScroll: true })
  }
  function close() {
    const composer = panel?.parentElement?.querySelector<HTMLTextAreaElement>('.composer textarea')
    app.sideExpanded = false
    app.side = ''
    void tick().then(() => composer?.focus({ preventScroll: true }))
  }
  function remove(id: SideTab) {
    const index = tabs.indexOf(id)
    const remaining = tabs.filter((tab) => tab !== id)
    app.unread.delete(id)
    app.sideTabs = remaining
    if (!remaining.length) close()
    else if (app.side === id) void select(remaining[Math.min(index, remaining.length - 1)], true)
    else if (app.side) focusTab(app.side)
  }
  function navigate(e: KeyboardEvent, i: number) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'Delete') {
      e.preventDefault()
      remove(tabs[i])
      return
    }
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key]
    if (next == null) return
    e.preventDefault()
    void select(tabs[(next + tabs.length) % tabs.length], true)
  }
  function escape(e: KeyboardEvent) {
    if (!app.side || e.key !== 'Escape' || app.panel || e.isComposing || e.defaultPrevented) return
    if (
      !app.sideExpanded &&
      !(e.target as Element)?.closest?.('aside, .side-button, .expand-panel, [data-side]')
    )
      return
    e.preventDefault()
    if (app.side === 'workflows' && app.workflowWorker) app.workflowWorker = ''
    else if (app.sideExpanded) app.sideExpanded = false
    else close()
  }

  let width = $state(Number(localStorage.getItem('cf:panelWidth')) || 0)
  let resizing = $state(false)
  let dragX = 0
  let dragWidth = 0
  function resize(value: number) {
    const workspace = panel?.parentElement
    if (workspace) width = Math.round(Math.max(340, Math.min(value, workspace.clientWidth - 460)))
  }
  function remember() {
    resizing = false
    localStorage.setItem('cf:panelWidth', String(width))
  }
</script>

{#snippet expandPanel()}
  <button
    class="icon expand-panel"
    aria-label={expandLabel}
    title={expandLabel}
    onclick={() => (app.sideExpanded = !app.sideExpanded)}
  >
    {#if app.sideExpanded}<Minimize2 size={15} />{:else}<Maximize2 size={15} />{/if}
  </button>
{/snippet}

<svelte:window onkeydown={escape} />
{#if app.side}
  <aside
    transition:panelSlide
    bind:this={panel}
    class:expanded={app.sideExpanded}
    aria-label={t('会话侧栏', 'Conversation panel')}
    style:--panel-width={width ? width + 'px' : undefined}
  >
    <button
      class="resize"
      class:resizing
      aria-label={t('调整侧栏宽度', 'Resize panel')}
      title={t('拖动调整宽度，双击还原', 'Drag to resize, double-click to reset')}
      onpointerdown={(e) => {
        if (!panel || e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        dragX = e.clientX
        dragWidth = panel.offsetWidth
        resizing = true
      }}
      onpointermove={(e) => {
        if (resizing) resize(dragWidth + dragX - e.clientX)
      }}
      onlostpointercapture={remember}
      ondblclick={() => {
        width = 0
        remember()
      }}
      onkeydown={(e) => {
        if (!panel || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
        e.preventDefault()
        resize(panel.offsetWidth + (e.key === 'ArrowLeft' ? 24 : -24))
        remember()
      }}
    ></button>
    <div class="side-header">
      <div
        role="tablist"
        style:width={tabs.length * 240 - 2 + 'px'}
        aria-label={t('侧栏标签', 'Panel tabs')}
      >
        {#each tabs as id, i (id)}
          {@const active = app.side === id}
          {@const unread = !active && app.unread.has(id)}
          {@const title = labels[id] + (unread ? t('，有新动态', ', new updates') : '')}
          <div class="tab" class:active role="presentation">
            <button
              id={'tab-' + id}
              role="tab"
              aria-selected={active}
              aria-controls={'view-' + id}
              aria-label={title}
              {title}
              tabindex={active ? 0 : -1}
              onclick={() => select(id)}
              onkeydown={(e) => navigate(e, i)}
              onauxclick={(e) => {
                if (e.button === 1) remove(id)
              }}
            >
              <span class="symbol" class:unread>
                {#if id === 'document'}
                  <FileIcon path={app.documentPath} />
                {:else}
                  {@const Icon =
                    id === 'tasks' && app.taskSection === 'commands' ? BackgroundCommandIcon : icons[id]}
                  <Icon size={14} />
                {/if}
              </span>
              <span class="label ellipsis">{labels[id]}</span>
            </button>
            <button
              class="close-tab"
              data-close={id}
              tabindex={active ? 0 : -1}
              aria-label={t('关闭', 'Close ') + labels[id]}
              title={t('关闭标签页', 'Close tab')}
              onclick={() => remove(id)}
            >
              <X size={12} />
            </button>
          </div>
        {/each}
      </div>
      {#if !tabs.includes('question')}
        <button
          class="icon open-question"
          aria-label={labels.question}
          title={labels.question}
          onclick={() => select('question')}
        >
          <MessageCirclePlus size={16} />
        </button>
      {/if}
      {#if app.side !== 'document'}{@render expandPanel()}{/if}
    </div>

    {#each tabs as id (id)}
      <div id={'view-' + id} role="tabpanel" aria-labelledby={'tab-' + id} hidden={app.side !== id}>
        {#if id === 'status' || id === 'mcp'}
          {#await import('./SessionInfo.svelte') then component}
            <component.default mcp={id === 'mcp'} />
          {:catch}<p>{t('无法打开会话信息', 'Unable to load session information')}</p>{/await}
        {:else if id === 'document'}
          {#await import('./DocumentView.svelte') then component}
            <component.default path={app.documentPath} cwd={app.cwd} {expandPanel} />
          {:catch}<p>{t('无法打开文件预览', 'Cannot load file preview')}</p>{/await}
        {:else if id === 'workflows'}
          {#await import('./Workflows.svelte') then component}
            <component.default />
          {:catch}<p>{t('无法打开工作流', 'Unable to load workflows')}</p>{/await}
        {:else if id === 'agents'}
          {#await import('./Agents.svelte') then component}
            <component.default />
          {:catch}<p>{t('无法打开子代理', 'Unable to load subagents')}</p>{/await}
        {:else if id === 'question'}
          {#await import('./SideChat.svelte') then component}
            <component.default />
          {:catch}<p>{t('无法打开侧聊', 'Unable to load side chat')}</p>{/await}
        {:else}
          {#await import('./Tasks.svelte') then component}
            <component.default
              monitor={id === 'monitor'}
              jobs={app.jobs.filter((job) => job.monitor === (id === 'monitor'))}
            />
          {:catch}<p>{t('无法打开任务', 'Unable to load tasks')}</p>{/await}
        {/if}
      </div>
    {/each}
  </aside>
{/if}

<style>
  @property --panel-zoom {
    syntax: '<number>';
    inherits: false;
    initial-value: 0;
  }
  aside {
    position: relative;
    z-index: 12;
    --side-size: clamp(340px, var(--panel-width, clamp(364px, 35.4vw, 532px)), 100% - 460px);
    --panel-size: calc(var(--side-size) + (100% - var(--side-size)) * var(--panel-zoom));
    width: var(--panel-size);
    margin-left: calc(var(--side-size) - var(--panel-size));
    transition: --panel-zoom 210ms var(--ease-out);
    flex: none;
    display: flex;
    min-height: 0;
    flex-direction: column;
    border-left: 1px solid var(--line);
    background: var(--bg);
    container: side / inline-size;
  }
  .resize {
    position: absolute;
    z-index: 3;
    inset: 0 auto 0 -4px;
    width: 7px;
    touch-action: none;
    cursor: col-resize;
    border-radius: 0;
    background: transparent;
  }
  .resize:is(:hover, :focus-visible)::after,
  .resizing::after {
    content: '';
    width: 2px;
    height: 100%;
    background: var(--subtle);
    opacity: 0.45;
  }
  .side-header {
    height: 45px;
    padding: 0 10px 0 8px;
    border-bottom: 1px solid var(--line);
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px;
    user-select: none;
  }
  .side-header .expand-panel {
    margin-left: auto;
  }
  .side-header .icon {
    width: 28px;
    height: 28px;
    color: var(--ink);
    border-radius: 50%;
  }
  [role='tablist'] {
    display: flex;
    min-width: 0;
    gap: 2px;
  }
  .tab {
    display: flex;
    align-items: center;
    height: 28px;
    flex: 1 1 238px;
    min-width: 24px;
    border-radius: 8px;
    color: var(--muted);
    container: tab / inline-size;
    transition:
      background-color 130ms,
      color 130ms;
  }
  .tab:is(:hover, :focus-within) {
    color: var(--ink);
    background: color-mix(in srgb, var(--hover) 62%, transparent);
  }
  .tab.active {
    background: var(--hover);
    color: var(--ink);
    min-width: 118px;
  }
  [role='tab'] {
    min-width: 0;
    flex: 1;
    height: 100%;
    padding: 0 3px 0 9px;
    gap: 5px;
    font-size: 13px;
    justify-content: start;
  }
  [role='tab']:is(:hover, :focus-visible) {
    background: transparent;
  }
  .symbol {
    position: relative;
    display: inline-flex;
  }
  .symbol.unread::after {
    content: '';
    position: absolute;
    top: -1px;
    right: -3px;
    background: var(--accent);
    border: 1px solid var(--bg);
    border-radius: 50%;
    width: 5px;
    height: 5px;
  }
  .close-tab {
    width: 20px;
    height: 20px;
    border-radius: 5px;
    color: var(--subtle);
    flex: none;
    margin-right: 5px;
    opacity: 0;
    pointer-events: none;
  }
  .tab:hover .close-tab,
  .tab:focus-within .close-tab,
  .tab.active .close-tab {
    opacity: 1;
    pointer-events: auto;
  }
  .close-tab:is(:hover, :focus-visible) {
    background: color-mix(in srgb, var(--ink) 8%, transparent);
    color: var(--ink);
  }
  @container tab (width < 100px) {
    .label,
    .close-tab {
      display: none;
    }
    [role='tab'] {
      justify-content: center;
      padding: 0;
    }
  }
  [role='tabpanel']:not([hidden]) {
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex: 1;
    animation: appear 170ms var(--ease-out);
  }
  /* Shared by the lazy-loaded workflow, agent and task lists. Keep the
     trailing indicator on the title line when a description appears. */
  aside :global(.side-row:not(:disabled):is(:hover, :focus-visible)) {
    background: var(--hover);
    color: var(--ink);
  }
  aside :global(.side-row:disabled) {
    opacity: 1;
    background: transparent;
  }
  .side-header button:focus-visible,
  aside :global(.side-row:focus-visible) {
    outline: 1px solid var(--muted);
    outline-offset: 1px;
  }
  aside :global(.side-chevron) {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 14px;
    height: 20px;
    color: var(--muted);
    transition:
      transform 160ms ease,
      opacity 130ms ease,
      color 130ms ease;
  }
  aside :global(.side-row:not(:disabled):is(:hover, :focus-visible) .side-chevron) {
    color: inherit;
  }
  aside :global(.side-row[aria-expanded='true'] > .side-chevron),
  aside :global(details[open] > summary.side-row > .side-chevron) {
    transform: rotate(90deg);
  }
  @media (hover: hover) {
    aside :global(.side-row:not(:hover, :focus-visible) .side-chevron.inspect) {
      opacity: 0;
    }
  }
  p {
    margin: 18px;
    color: var(--muted);
  }
  @container side (width < 380px) {
    .side-header {
      padding-inline: 5px;
      gap: 2px;
    }
    .tab.active {
      min-width: 110px;
    }
  }
  @container workspace (width <= 800px) {
    .resize {
      display: none;
    }
  }
  /* Fit the panel to the space left by the project list. Below 400px of
     chat plus 340px of panel, float over the chat inside this workspace. */
  @container workspace (width < 740px) {
    aside {
      position: absolute;
      inset: 0 0 0 auto;
      box-shadow: -10px 5px 28px #0000000c;
      --side-size: min(max(90%, 340px), 100%, 428px);
    }
  }
  aside.expanded {
    --panel-zoom: 1;
    border-left: 0;
    box-shadow: none;
  }
  .expanded .resize {
    display: none;
  }
</style>
