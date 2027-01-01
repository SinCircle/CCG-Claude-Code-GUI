<script lang="ts">
  import { invoke } from '@tauri-apps/api/core'
  import { confirm } from '@tauri-apps/plugin-dialog'
  import {
    ArrowUpRight,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    ChevronsDownUp,
    ChevronsUpDown,
    FlaskConical,
    Info,
    RotateCw,
    Undo2,
    WrapText,
  } from 'lucide-svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import FileIcon from '../FileIcon.svelte'
  import { documentAction } from '../documentTypes'
  import { disclose } from '../motion'
  import { ui, t } from '../session.svelte'
  import { currentComposer, dropInto } from '../composerDrop'
  import { basename, normalize } from '../claude'
  import { type ReviewSelection, reviewDiff, type ReviewFile } from './review'
  import ReviewHunks from './ReviewHunks.svelte'
  import { onMount, tick } from 'svelte'
  let { evidence }: { evidence: ReviewSelection } = $props()
  const app = $derived(ui.app)
  const cwd = $derived(app.cwd)
  class Cursor {
    index = $state(0)
    view?: ReturnType<typeof ReviewHunks>
  }
  let items = $state.raw<{ file: ReviewFile; diff: ReturnType<typeof reviewDiff>; cursor: Cursor }[]>([])
  const files = $derived(items.map((item) => item.file))
  let loading = $state(true)
  let undoing = $state(false)
  let info = $state('')
  const openFiles = new SvelteSet<string>()
  let wrap = $state(false)
  const totals = $derived.by(() => {
    let added = 0,
      removed = 0,
      known = 0
    for (const { diff } of items) {
      if (!diff) continue
      known++
      added += diff.added
      removed += diff.removed
    }
    return { added, removed, known }
  })
  const allFolded = $derived(files.every((f) => !openFiles.has(f.path)))
  const foldLabel = $derived(
    allFolded ? t('展开所有文件', 'Expand all files') : t('收起所有文件', 'Collapse all files'),
  )
  const reloadLabel = $derived(t('重新核对文件', 'Recheck files'))
  const undoLabel = $derived(t('撤销该文件的本轮改动', 'Undo changes to this file'))
  const prevLabel = $derived(t('上一处改动', 'Previous change'))
  const nextLabel = $derived(t('下一处改动', 'Next change'))
  const openLabel = $derived(t('在标签页查看文件', 'View file in tab'))
  function toggleAll() {
    if (allFolded) for (const f of files) openFiles.add(f.path)
    else openFiles.clear()
  }
  onMount(() => {
    if (evidence.fallback.length) void load()
    else loading = false
  })
  function pathName(path: string) {
    return normalize(path).startsWith(normalize(cwd) + '/')
      ? path.slice(normalize(cwd).length + 1).replaceAll('\\', '/')
      : path
  }
  function reason(status: string) {
    switch (status) {
      case 'unchanged':
        return t('本轮没有净变化', 'No net change')
      case 'restored':
        return t('已恢复到本轮修改前', 'Restored to the pre-turn version')
      case 'later':
        return t(
          '后续操作也编辑过此文件，只能查看。',
          'A later operation edited this file. Review only.',
        )
      case 'interleaved':
        return t(
          '两次编辑之间有其他改动，无法安全合并。',
          'Another change interrupted this edit sequence.',
        )
      case 'outside':
        return t('文件在项目外，只能查看。', 'Outside the project. Review only.')
      case 'conflict':
        return t(
          '文件已有其他改动，无法核实来源。仅显示本轮差异。',
          'File changed outside this turn. Showing only the recorded diff.',
        )
      case 'other':
        return t(
          '其他会话随后修改了这个文件。仅显示本轮差异。',
          'Another chat edited this file later. Showing only this turn’s diff.',
        )
      case 'unavailable':
        return t('当前文件不可核实，只能查看。', 'Current file unavailable. Review only.')
      case 'ready':
        return ''
      default:
        return t(
          '缺少完整的修改前记录，无法核实差异或撤销。',
          'No reliable baseline. Diff and undo unavailable.',
        )
    }
  }
  async function load() {
    const { fallback, calls } = evidence
    loading = true
    info = ''
    let result: ReviewFile[]
    try {
      if (!app.id || !calls.length || calls.some((id) => !id)) throw new Error()
      result = await invoke<ReviewFile[]>('review_changes', { id: app.id, calls })
      if (!result?.length) result = fallback
    } catch {
      result = fallback
    } finally {
      loading = false
    }
    // Apply the default once, after grouping edits by file. A recheck must
    // respect a file the user has since collapsed.
    if (!items.length && result.length === 1) openFiles.add(result[0].path)
    // Rechecking the disk can change the undo token without changing the
    // recorded diff. Preserve revealed lines and the horizontal position.
    const previous = new Map(items.map((item) => [item.file.path, item]))
    items = result.map((file) => {
      const old = previous.get(file.path)
      const reuse =
        old?.diff &&
        old.file.before === file.before &&
        old.file.after === file.after &&
        old.file.created === file.created
      if (reuse) return { ...old, file }
      return { file, diff: reviewDiff(file), cursor: new Cursor() }
    })
  }
  async function undo(f: ReviewFile) {
    const { id } = app
    if (!id || !f.token || undoing || loading || app.busy) return
    undoing = true
    info = ''
    try {
      const message = f.created
        ? t('将本轮新建的文件移到回收站？', 'Move this newly created file to the Recycle Bin?')
        : t(
            '恢复到本轮首次修改前？更早的改动会保留。',
            'Restore this file to the start of the turn? Earlier changes will be kept.',
          )
      if (
        !(await confirm(message + '\n\n' + f.path, {
          kind: 'warning',
          title: t('撤销文件改动', 'Undo file changes'),
          okLabel: t('撤销', 'Undo'),
          cancelLabel: t('取消', 'Cancel'),
        }))
      )
        return
      if (
        id !== app.id ||
        app.busy ||
        app.side !== 'review' ||
        app.review !== evidence ||
        !files.includes(f)
      )
        return
      await invoke('undo_change', { id, calls: evidence.calls, token: f.token })
      await load()
    } catch {
      await load()
      info = t('无法安全撤销，文件未被覆盖。', 'Could not safely undo. Nothing was overwritten.')
    } finally {
      undoing = false
    }
  }
  async function quote(f: ReviewFile, n: number, kind: string, text: string) {
    if (app.sideExpanded) {
      app.sideExpanded = false
      await tick()
    }
    const node = currentComposer()
    if (!node || app.editing || node.closest('[inert]')) {
      info = t('请先返回输入框。', 'Return to the composer first.')
      return
    }
    const source = pathName(f.path) + ':' + n + (kind === '-' ? t('（修改前）', ' (before)') : '')
    dropInto(node, { source, text: text || ' ' })
    node.querySelector('textarea')?.focus({ preventScroll: true })
  }
</script>

{#snippet stats(added: number, removed: number)}
  {#if added || removed}
    <span class="stats">
      {#if added}<span class="plus">+{added.toLocaleString()}</span>{/if}
      {#if removed}<span class="minus">−{removed.toLocaleString()}</span>{/if}
    </span>
  {/if}
{/snippet}

<div class="review-panel" aria-busy={loading}>
  {#if files.length}
    <div class="review-toolbar">
      <div class="summary">
        <span>
          {t(files.length + ' 个文件', files.length + (files.length === 1 ? ' file' : ' files'))}
        </span>
        {#if totals.known && totals.known < files.length}
          <span
            class="partial"
            title={t('部分文件缺少可核实的差异', 'Some files have no verifiable diff')}
          >
            {t('已核实 ' + totals.known, totals.known + ' verified')}
          </span>
        {/if}
        {@render stats(totals.added, totals.removed)}
      </div>
      {#if totals.added || totals.removed}
        <button
          type="button"
          class="icon wrap-toggle"
          class:selected={wrap}
          aria-pressed={wrap}
          title={wrap ? t('关闭自动换行', 'Disable word wrap') : t('开启自动换行', 'Enable word wrap')}
          aria-label={t('自动换行', 'Word wrap')}
          onclick={() => (wrap = !wrap)}
        >
          <WrapText size={15} />
        </button>
      {/if}
      {#if files.length > 1}
        <button
          type="button"
          class="icon fold-files"
          aria-label={foldLabel}
          title={foldLabel}
          onclick={toggleAll}
        >
          {#if allFolded}<ChevronsUpDown size={15} />{:else}<ChevronsDownUp size={15} />{/if}
        </button>
      {/if}
      <button
        type="button"
        class="icon refresh"
        title={reloadLabel}
        aria-label={reloadLabel}
        disabled={loading || undoing}
        onclick={load}
      >
        <RotateCw size={14} />
      </button>
    </div>
  {/if}
  {#if info}<div class="note" role="status"><Info size={14} />{info}</div>{/if}
  <div class="review-body scroll">
    {#if loading && !files.length}
      <div class="note">{t('正在核对改动…', 'Checking changes…')}</div>
    {/if}
    {#each items as { file: f, diff, cursor } (f.path)}
      {@const path = pathName(f.path)}
      {@const name = basename(path)}
      {@const dot = name.lastIndexOf('.')}
      {@const dir = path.slice(0, -name.length)}
      {@const expanded = openFiles.has(f.path)}
      {@const note = reason(f.status)}
      <section class="review-file">
        <div class="file-row">
          <div class="file-info">
            <button
              type="button"
              class="side-row file-toggle"
              aria-expanded={expanded}
              title={f.path +
                (f.calls.length > 1
                  ? ' · ' + t('编辑 ' + f.calls.length + ' 次', f.calls.length + ' edits')
                  : '')}
              onclick={() => (expanded ? openFiles.delete(f.path) : openFiles.add(f.path))}
            >
              <span class="side-chevron"><ChevronRight size={14} /></span>
              <span class="glyph"><FileIcon path={f.path} size={15} /></span>
              <span class="path document-path" data-file-path={f.path}>
                {#if dir}<span class="dir ellipsis"><bdi dir="ltr">{dir}</bdi></span>{/if}<span
                  class="name"
                >
                  {#if dot > 0 && name.length - dot <= 10}
                    <span class="ellipsis">{name.slice(0, dot)}</span><span>{name.slice(dot)}</span>
                  {:else}
                    <span class="ellipsis">{name}</span>
                  {/if}
                </span>
              </span>
            </button>
            {#if expanded && diff && diff.changes.length > 1}
              <div class="change-nav">
                <span aria-live="polite">{cursor.index + 1}/{diff.changes.length}</span>
                <button
                  type="button"
                  title={prevLabel}
                  aria-label={prevLabel}
                  onclick={() => cursor.view?.jump(-1)}
                >
                  <ChevronUp size={14} />
                </button>
                <button
                  type="button"
                  title={nextLabel}
                  aria-label={nextLabel}
                  onclick={() => cursor.view?.jump(1)}
                >
                  <ChevronDown size={14} />
                </button>
              </div>
            {/if}
            {#if diff}{@render stats(diff.added, diff.removed)}{/if}
          </div>
          {#if documentAction(f.path) === 'preview' && !(f.created && f.status === 'restored')}
            <button
              type="button"
              class="icon open-file"
              title={openLabel}
              aria-label={openLabel}
              onclick={() =>
                app.openDocument(
                  f.path,
                  f.status === 'ready' ? diff?.changes[cursor.index]?.target : undefined,
                )}
            >
              <ArrowUpRight size={15} />
            </button>
          {/if}
          {#if f.token && diff && !diff.limited}
            <button
              type="button"
              class="icon undo"
              title={undoLabel}
              aria-label={t('撤销文件改动', 'Undo file changes')}
              disabled={undoing || loading || app.busy}
              onclick={() => undo(f)}
            >
              <Undo2 size={14} />
            </button>
          {/if}
        </div>
        {#if expanded}
          <div class="detail" transition:disclose>
            {#if note}<div class="note"><Info size={14} />{note}</div>{/if}
            {#if diff?.lines.length}
              {#key diff}
                <ReviewHunks
                  file={f}
                  {diff}
                  bind:this={cursor.view}
                  bind:current={cursor.index}
                  {wrap}
                  onquote={(line) => quote(f, line.number, line.kind, line.text)}
                />
              {/key}
            {/if}
            {#if !diff && f.after != null}<div class="note">
                <Info size={14} />
                {t(
                  '差异过大，请展开执行过程查看。',
                  'Large diff. Inspect the individual calls for details.',
                )}
              </div>{/if}
          </div>
        {/if}
      </section>
    {/each}
    {#each evidence.tests as test}
      <div class="test-result">
        <div class="test-command">
          <FlaskConical size={15} />
          <code>{test.cmd}</code>
          {#if test.failed}<span class="minus">{t('失败', 'Failed')}</span>
          {:else if test.passed}<span class="plus">
              {t('通过 ' + test.passed + ' 项', test.passed + ' passed')}
            </span>{/if}
        </div>
        <pre>{test.text || t('没有可核实的输出', 'No recorded output')}</pre>
      </div>
    {/each}
  </div>
</div>

<style>
  .review-panel {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    font: var(--ui-font);
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }
  .review-body {
    overflow: auto;
    overscroll-behavior: contain;
    flex: 1;
    min-height: 0;
    scroll-padding-top: 39px;
    padding: 0 4px 16px 12px;
  }
  .review-body > :first-child {
    margin-top: 10px;
  }
  .review-toolbar,
  .summary,
  .path,
  .file-info,
  .change-nav,
  .stats,
  .glyph,
  .test-command {
    display: flex;
    align-items: center;
  }
  .review-toolbar {
    flex: none;
    min-height: 40px;
    padding: 5px 12px 5px 16px;
    border-bottom: 1px solid var(--line);
    gap: 2px;
    color: var(--muted);
    user-select: none;
  }
  .summary {
    gap: 2px 10px;
    flex: 1;
    flex-wrap: wrap;
    min-width: 0;
    font-size: 12px;
  }
  .partial {
    color: var(--subtle);
  }
  .stats {
    gap: 6px;
    flex: none;
    font-size: 12px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
  .plus {
    color: var(--green);
  }
  .minus {
    color: var(--red);
  }
  button.icon {
    width: 27px;
    height: 27px;
    border-radius: 7px;
  }
  .review-panel button:focus-visible {
    outline-offset: -2px;
  }
  .review-file {
    overflow: clip;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    container-type: inline-size;
  }
  .review-file + .review-file,
  .test-result:not(:first-child) {
    margin-top: 10px;
  }
  .test-result + .test-result {
    border-top: 1px solid var(--line);
  }
  .file-row {
    --action-size: 27px;
    display: grid;
    grid-template-columns: minmax(0, 1fr) var(--action-size);
    align-items: center;
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 5px 5px 5px 7px;
    min-height: 39px;
    gap: 1px;
    background: var(--panel);
    transition: background-color 130ms var(--ease-out);
  }
  .file-row:has([aria-expanded='true']) {
    box-shadow: inset 0 -1px var(--line);
  }
  .file-row:has(.file-toggle:is(:hover, :focus-visible)) {
    background: var(--hover);
  }
  .file-row:has(.file-toggle:focus-visible) {
    outline: 1px solid var(--muted);
    outline-offset: -1px;
    border-radius: 11px;
  }
  .file-info {
    min-width: 0;
    gap: 8px;
    padding-right: 5px;
  }
  .change-nav {
    color: var(--muted);
    font: var(--meta-font);
    font-variant-numeric: tabular-nums;
  }
  .change-nav span {
    text-align: right;
    margin-right: 3px;
  }
  .change-nav button {
    width: 23px;
    height: 23px;
    border-radius: 6px;
  }
  .review-body:has(.undo) .file-row {
    grid-template-columns: minmax(0, 1fr) repeat(2, var(--action-size));
  }
  .file-row button.icon {
    width: var(--action-size);
  }
  .file-row .undo {
    grid-column: 3;
  }
  .file-toggle {
    --hover: transparent;
    flex: 1;
    min-width: 0;
    gap: 6px;
    justify-content: flex-start;
    padding: 4px 6px;
  }
  .file-row .file-toggle.side-row:focus-visible {
    outline: none;
  }
  /* Extend the toggle to the sticky header, keeping file drags and actions independent. */
  .file-toggle::before {
    content: '';
    position: absolute;
    inset: 0;
  }
  .file-toggle .path,
  .file-row .change-nav,
  .file-row > button {
    position: relative;
  }
  .glyph,
  .dir {
    color: var(--subtle);
  }
  .path {
    flex: 1;
    min-width: 0;
    text-align: left;
  }
  .dir {
    direction: rtl;
    flex: 0 1 auto;
  }
  .name {
    display: flex;
    overflow: hidden;
    font-weight: var(--heading-weight);
    flex: none;
    max-width: 100%;
  }
  .file-row .undo:hover:not(:disabled) {
    color: var(--red);
  }
  .note {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 9px 13px;
    color: var(--muted);
    font: var(--meta-font);
  }
  .note :global(svg),
  .test-command :global(svg) {
    margin-top: 2px;
    flex: none;
    color: var(--subtle);
  }
  @container (width < 410px) {
    .file-info {
      gap: 5px;
    }
    .file-toggle {
      gap: 4px;
      padding-inline: 3px;
    }
    .change-nav button {
      width: 21px;
    }
    .file-info:has(.change-nav) .dir {
      display: none;
    }
    .file-row {
      --action-size: 23px;
      padding-inline: 4px;
    }
  }
  .test-result {
    padding: 6px 4px;
  }
  .test-command {
    align-items: flex-start;
    gap: 8px;
    font-size: 12px;
  }
  .test-command span {
    white-space: nowrap;
  }
  .test-command code {
    flex: 1;
    min-width: 0;
  }
  .test-result code,
  .test-result pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font: 12.5px/20px var(--mono);
  }
  .test-result pre {
    padding: 8px 12px;
    background: var(--hover);
    color: var(--muted);
    border-radius: 8px;
    margin: 9px 0 0;
    user-select: text;
  }
</style>
