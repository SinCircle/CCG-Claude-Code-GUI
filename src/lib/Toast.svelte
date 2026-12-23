<script lang="ts">
  import type { Snippet } from 'svelte'
  import { AlertCircle, Check, X } from 'lucide-svelte'
  import { t } from './session.svelte'
  import { surface } from './motion'

  let {
    kind,
    message,
    close,
    children,
  }: {
    kind: 'error' | 'setup' | 'success'
    message: string
    close?: () => void
    children?: Snippet
  } = $props()
</script>

<div
  class="toast {kind}"
  role={kind === 'error' ? 'alert' : 'status'}
  transition:surface|global={'toast'}
>
  {#if kind === 'error'}<AlertCircle size={18} />
  {:else if kind === 'success'}<Check size={15} />{/if}
  <div>{message}</div>
  {@render children?.()}
  {#if close}
    <button class="icon" aria-label={t('关闭', 'Close')} onclick={close}>
      <X size={16} />
    </button>
  {/if}
</div>

<style>
  .toast {
    position: fixed;
    display: flex;
    align-items: center;
    gap: 10px;
    z-index: 120;
    top: 54px;
    left: 50%;
    transform: translateX(-50%);
    width: max-content;
    max-width: min(680px, 94vw);
    padding: 9px 10px 9px 15px;
    border: 1px solid var(--line);
    border-radius: 13px;
    background: var(--panel);
    color: var(--red);
    box-shadow: var(--menu-shadow);
    font-size: 13px;
  }
  .toast div {
    overflow-wrap: anywhere;
    max-height: 30vh;
    overflow: auto;
    white-space: pre-line;
  }
  .toast.setup {
    color: var(--muted);
  }
  .toast.success {
    top: 8px;
    height: 32px;
    padding: 0 12px;
    gap: 6px;
    border-radius: 999px;
    color: var(--ink);
    pointer-events: none;
  }
</style>
