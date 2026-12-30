<script lang="ts">
  import { version } from '../../../package.json'
  import { t, ui } from '../session.svelte'
  import Choice from './Choice.svelte'
  import ReleaseNotes from './ReleaseNotes.svelte'
  import { releases } from './releases'

  const entries = $derived(releases(ui.app.lang))
  let selected = $state(version)
  const release = $derived(entries.find((r) => r.number === selected) ?? entries[0])
  const options = $derived(entries.map(({ number }) => [number, 'v' + number]))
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
  <div aria-live="polite"><ReleaseNotes body={release.body} /></div>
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
  @container settings (max-width: 440px) {
    .release {
      margin-left: 0;
    }
  }
</style>
