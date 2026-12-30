<script lang="ts">
  import { FileDiff, FlaskConical } from 'lucide-svelte'
  import { ui, t } from '../session.svelte'
  import { turnEvidence } from './review'
  import type { ProcessRow } from './turns'
  import type { Lang } from './feed'
  let { row, lang, oninspect }: { row: ProcessRow; lang: Lang; oninspect?: () => void } = $props()
  const app = $derived(ui.app)
  const evidence = $derived(turnEvidence(row, lang, app.cwd))
  const failed = $derived(evidence.tests.some((test) => test.failed))
  const passed = $derived(evidence.tests.length === 1 ? evidence.tests[0].passed : 0)
  const active = $derived(app.side === 'review' && app.review?.key === row.key)
  function show() {
    oninspect?.()
    app.openReview({ key: row.key, ...evidence })
  }
</script>

{#if evidence.fallback.length || evidence.tests.length}
  <button
    class="review-tools fold-toggle"
    class:active
    aria-controls={active ? 'view-review' : undefined}
    onclick={show}
  >
    {#if evidence.fallback.length}
      <span class="review-toggle">
        <FileDiff size={14} />
        <span>{t('本轮改动', 'Changes')} {evidence.fallback.length}</span>
      </span>
    {/if}
    {#if evidence.tests.length}
      <span class="test-toggle" class:failed class:passed={!!passed}>
        <FlaskConical size={14} />
        <span>
          {failed
            ? t('测试失败', 'Tests failed')
            : passed
              ? t('通过 ' + passed + ' 项', passed + ' passed')
              : t('测试记录', 'Test runs')}
        </span>
      </span>
    {/if}
  </button>
{/if}

<style>
  .review-tools {
    align-self: start;
    display: flex;
    flex-wrap: wrap;
    gap: 0 16px;
    padding: 0;
    font: var(--fold-font);
    color: var(--muted);
    text-align: start;
  }
  .review-tools.active {
    color: var(--ink);
  }
  .review-tools > span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 22px;
  }
  .passed > :global(svg) {
    color: var(--green);
  }
  .failed > :global(svg) {
    color: var(--red);
  }
</style>
