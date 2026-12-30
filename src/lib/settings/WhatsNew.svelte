<script lang="ts">
  import { ArrowRight, ChevronDown, X } from 'lucide-svelte'
  import { onMount } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { version } from '../../../package.json'
  import { appUpdate } from '../appUpdate.svelte'
  import { disclose } from '../motion'
  import Modal from '../Modal.svelte'
  import { t, ui } from '../session.svelte'
  import { releases } from './releases'
  import ReleaseNotes from './ReleaseNotes.svelte'

  let { since, close }: { since: string; close: () => void } = $props()
  const entries = $derived(releases(ui.app.lang, since))
  const expanded = new SvelteSet([version])
  const id = $props.id()

  onMount(() => {
    if (!entries.length) close()
    else appUpdate.markChangesShown()
  })
</script>

{#if entries.length}
  <Modal title={t('更新日志', 'What’s new')} cancel={close}>
    {#snippet header()}
      <span class="range">
        v{since}<ArrowRight size={13} aria-hidden="true" />v{version}
      </span>
      <button class="icon close" aria-label={t('关闭', 'Close')} onclick={close}>
        <X size={17} />
      </button>
    {/snippet}
    <div class="releases">
      {#each entries as entry, index (entry.number)}
        {@const open = expanded.has(entry.number)}
        <section>
          <button
            class="release"
            aria-expanded={open}
            aria-controls={id + '-' + index}
            onclick={() => (open ? expanded.delete(entry.number) : expanded.add(entry.number))}
          >
            <span class="version">v{entry.number}</span>
            <span class="title">{entry.title}</span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          <div id={id + '-' + index}>
            {#if open}
              <div class="content" transition:disclose>
                <ReleaseNotes body={entry.body} />
              </div>
            {/if}
          </div>
        </section>
      {/each}
    </div>
  </Modal>
{/if}

<style>
  .range,
  .version {
    font: var(--ui-font);
    font-variant-numeric: tabular-nums;
    color: var(--subtle);
    white-space: nowrap;
  }
  .range {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 2px;
  }
  .close {
    margin-left: auto;
  }
  .releases {
    padding: 8px 16px 12px;
  }
  section {
    position: relative;
  }
  section:not(:last-child)::before {
    content: '';
    position: absolute;
    left: 11px;
    top: 29px;
    bottom: -13px;
    width: 1px;
    background: var(--line);
    pointer-events: none;
  }
  .release {
    display: grid;
    width: 100%;
    grid-template-columns: 7px auto minmax(0, 1fr) 15px;
    align-items: start;
    gap: 11px;
    text-align: left;
    white-space: normal;
    padding: 11px 8px;
    line-height: 21px;
  }
  .release::before {
    content: '';
    width: 7px;
    height: 7px;
    border-radius: 50%;
    margin-top: 7px;
    background: color-mix(in srgb, var(--subtle) 36%, var(--panel));
  }
  section:first-child .release::before {
    background: var(--accent);
  }
  .title {
    font-weight: 560;
    overflow-wrap: anywhere;
  }
  .release :global(svg) {
    margin-top: 3px;
    color: var(--muted);
    transition: rotate 180ms var(--ease-out);
  }
  .release[aria-expanded='false'] :global(svg) {
    rotate: -90deg;
  }
  .content {
    padding: 0 9px 13px 26px;
  }
  @media (max-width: 460px) {
    .releases {
      padding-inline: 12px;
    }
    .release {
      gap: 8px;
    }
  }
</style>
