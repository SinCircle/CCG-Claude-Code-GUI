<script lang="ts">
  import type { Snippet } from 'svelte'
  import { surface } from './motion'

  let {
    title,
    header,
    cancel,
    children,
    actions,
    wide = false,
  }: {
    title: string
    header?: Snippet
    cancel: () => void
    children: Snippet
    actions?: Snippet
    wide?: boolean
  } = $props()
  let dialog: HTMLDialogElement
  let heading: HTMLHeadingElement
  const id = $props.id()
</script>

<dialog
  class="modal"
  class:wide
  class:reading={!actions}
  aria-labelledby={id}
  aria-describedby={actions ? id + '-body' : undefined}
  bind:this={dialog}
  transition:surface|global={'dialog'}
  onintrostart={() => {
    dialog.showModal()
    if (!actions) {
      heading.tabIndex = -1
      heading.focus({ preventScroll: true })
    }
  }}
  onoutrostart={() => dialog.close()}
  onkeydown={(e) => {
    if (!actions || e.key === 'Escape') e.stopPropagation()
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
    <header>
      <h3 {id} bind:this={heading}>{title}</h3>
      {@render header?.()}
    </header>
    <div class="body" id="{id}-body">{@render children()}</div>
    {#if actions}<div class="actions">{@render actions()}</div>{/if}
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
  dialog.reading {
    --modal-width: 568px;
    --modal-padding: 0;
  }
  dialog.modal > .pad {
    max-height: 92vh;
    display: flex;
    flex-direction: column;
    user-select: text;
  }
  header {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .reading header {
    padding: 16px 17px 13px 24px;
    border-bottom: 1px solid var(--line);
  }
  .reading .body {
    margin: 0;
    max-height: min(65vh, 580px);
    overscroll-behavior: contain;
  }
  h3 {
    margin: 0;
    font-size: 17px;
    font-weight: 570;
  }
  .reading h3:focus {
    outline: none;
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
