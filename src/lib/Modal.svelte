<script lang="ts">
  import type { Snippet } from 'svelte'
  import { surface } from './motion'

  let {
    title,
    cancel,
    children,
    actions,
    wide = false,
  }: {
    title: string
    cancel: () => void
    children: Snippet
    actions: Snippet
    wide?: boolean
  } = $props()
  let dialog: HTMLDialogElement
  const id = $props.id()
</script>

<dialog
  class="modal"
  class:wide
  aria-labelledby={id}
  aria-describedby="{id}-body"
  bind:this={dialog}
  transition:surface|global={'dialog'}
  onintrostart={() => dialog.showModal()}
  onoutrostart={() => dialog.close()}
  onkeydown={(e) => {
    if (e.key === 'Escape') e.stopPropagation()
  }}
  oncancel={(e) => {
    e.preventDefault()
    cancel()
  }}
  onpointerdown={(e) => {
    if (e.target === dialog) cancel()
  }}
>
  <div class="pad">
    <h3 {id}>{title}</h3>
    <div class="body" id="{id}-body">{@render children()}</div>
    <div class="actions">{@render actions()}</div>
  </div>
</dialog>

<style>
  dialog {
    --modal-width: 380px;
    --modal-padding: 22px;
  }
  dialog.wide {
    --modal-width: 528px;
  }
  dialog.modal > .pad {
    max-height: 92vh;
    display: flex;
    flex-direction: column;
    user-select: text;
  }
  h3 {
    margin: 0;
    font-size: 17px;
    font-weight: 570;
  }
  .body {
    overflow: auto;
    margin: 6px 0 22px;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    font: var(--ui-font);
  }
</style>
