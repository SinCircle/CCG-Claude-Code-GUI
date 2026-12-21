<script lang="ts">
  import { tick } from 'svelte'
  import { Square } from 'lucide-svelte'
  import { disclose } from './motion'
  import RunIcon from './RunIcon.svelte'
  import { ui, t } from './session.svelte'

  let {
    id,
    active,
    stopping,
    kind,
    question,
    onstop,
  }: {
    id: string
    active: boolean
    stopping: string
    kind: 'job-stop' | 'stop' | 'stop-workflow'
    question: string
    onstop: () => void
  } = $props()
  let pending = $state('')
  let trigger: HTMLButtonElement
  let cancelButton = $state<HTMLButtonElement>()
  const armed = $derived(!!pending && pending === id && active && !stopping)
  $effect(() => {
    if (!armed) {
      pending = ''
      return
    }
    cancelButton?.focus({ preventScroll: true })
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || ui.app.panel) return
      e.preventDefault()
      cancel()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  })
  async function cancel() {
    pending = ''
    await tick()
    trigger?.focus({ preventScroll: true })
  }
</script>

<!-- Keep the trigger's space. A second click at the same point must never confirm. -->
<button
  bind:this={trigger}
  class="trigger {armed ? '' : kind}"
  class:workflow={kind === 'stop-workflow'}
  class:armed
  aria-hidden={armed}
  disabled={!!stopping || armed || !active}
  onclick={() => (pending = id)}
>
  {#if stopping === id}
    <RunIcon state="running" label={t('正在停止', 'Stopping')} />
  {:else}
    <Square size={10} />{t('停止', 'Stop')}
  {/if}
</button>
{#if armed}
  <div class="confirm" role="group" aria-label={question} transition:disclose|global>
    <span>{question}</span>
    <button bind:this={cancelButton} onclick={cancel}>{t('取消', 'Cancel')}</button>
    <button
      class="danger-text {kind}"
      onclick={(e) => {
        if (!armed || e.detail > 1) return
        pending = ''
        onstop()
      }}
    >
      {t('确认停止', 'Confirm stop')}
    </button>
  </div>
{/if}

<style>
  button {
    gap: 5px;
    color: var(--muted);
    font: var(--meta-font);
    border-radius: 6px;
    padding: 3px 7px;
    white-space: nowrap;
  }
  button:enabled:is(:hover, :focus-visible) {
    color: var(--ink);
    background: var(--hover);
  }
  .trigger {
    margin-left: auto;
    flex: none;
    transition-property: background-color, color, opacity;
  }
  .trigger.armed {
    opacity: 0;
    user-select: none;
  }
  .trigger.workflow {
    margin-top: 5px;
  }
  /* Include the flex row gap in the slide so it doesn't snap shut on unmount. */
  :global(.actions):has(> .confirm),
  :global(.bar):has(> .confirm),
  :global(.heading):has(> .confirm) {
    row-gap: 0;
  }
  .confirm {
    display: flex;
    flex: 0 0 100%;
    align-items: center;
    gap: 4px;
    padding: 8px 0 4px;
    color: var(--ink);
    font: var(--meta-font);
  }
  :global(.actions) > .confirm {
    padding-top: 7px;
  }
  .confirm span {
    flex: 1;
  }
  .confirm .danger-text {
    color: var(--red);
  }
</style>
