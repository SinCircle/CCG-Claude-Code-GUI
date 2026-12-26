<script lang="ts">
  import DOMPurify from 'dompurify'
  import { marked } from 'marked'
  import zh from '../../../docs/CHANGELOG.md?raw'
  import en from '../../../docs/CHANGELOG.en.md?raw'
  import { version } from '../../../package.json'
  import { t } from '../session.svelte'
  import Choice from './Choice.svelte'

  // Keep each version's subheadings and lists together. Skip the document
  // title and navigation, which belong to the repository view.
  const releases = $derived(
    t(zh, en)
      .split(/^## /m)
      .slice(1)
      .map((section) => {
        const [heading, ...lines] = section.trim().split(/\r?\n/)
        const [number, ...title] = heading.split(' ')
        return { number, title: title.join(' '), body: lines.join('\n') }
      }),
  )
  let selected = $state(version)
  const release = $derived(releases.find((r) => r.number === selected) ?? releases[0])
  const options = $derived(releases.map(({ number }) => [number, 'v' + number]))
  const notes = $derived(
    DOMPurify.sanitize(marked.parse(release.body, { async: false }), {
      ALLOWED_TAGS: ['ul', 'li', 'p', 'strong', 'em', 'code', 'h3'],
      ALLOWED_ATTR: [],
    }),
  )
</script>

<div class="release">
  <div class="heading">
    <strong>{release.title}</strong>
    <Choice
      label={t('日志版本', 'Release version')}
      value={release.number}
      {options}
      choose={(next) => (selected = next)}
    />
  </div>
  {#key release.number}
    <div class="notes" aria-live="polite">{@html notes}</div>
  {/key}
</div>

<style>
  .release {
    margin: 5px 0 5px 20px;
    overflow-wrap: anywhere;
  }
  .heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 6px;
  }
  strong {
    font-size: 14px;
    font-weight: 580;
  }
  .heading :global(.choice) {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .notes {
    color: var(--subtle);
    font-size: 13px;
    line-height: 1.65;
    user-select: text;
  }
  .notes :global(ul) {
    padding-left: 1.25em;
    margin: 0;
  }
  .notes :global(li + li) {
    margin-top: 5px;
  }
  .notes :global(li::marker) {
    color: var(--muted);
  }
  .notes :global(h3) {
    font: inherit;
    font-weight: 550;
    color: var(--ink);
    margin: 12px 0 4px;
  }
  .notes :global(code) {
    font: 0.94em var(--mono);
  }
  @container settings (max-width: 440px) {
    .release {
      margin-left: 0;
    }
  }
</style>
