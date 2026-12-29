<script lang="ts">
  import { invoke } from '@tauri-apps/api/core'
  import { confirm } from '@tauri-apps/plugin-dialog'
  import { ChevronDown, ChevronRight, FileDiff, FlaskConical, Undo2, Quote } from 'lucide-svelte'
  import { ui, t } from '../session.svelte'
  import { currentComposer, dropInto } from '../composerDrop'
  import { normalize } from '../claude'
  import { turnEvidence, reviewDiff, type ReviewFile } from './review'
  import type { ProcessRow } from './turns'
  import type { Lang } from './feed'
  let {
    row,
    lang,
    cwd,
    open,
    onopen,
  }: { row: ProcessRow; lang: Lang; cwd: string; open: boolean; onopen: () => void } = $props()
  const app = $derived(ui.app)
  const evidence = $derived(turnEvidence(row, lang))
  const failed = $derived(evidence.tests.some((test) => test.failed))
  const passed = $derived(evidence.tests.length === 1 ? evidence.tests[0].passed : 0)
  let panel = $state<'' | 'changes' | 'tests'>('')
  let files = $state.raw<ReviewFile[]>([])
  let selected = $state(0)
  let loading = $state(false)
  let undoing = $state(false)
  let info = $state('')
  let request = 0
  const file = $derived(files[selected])
  const diffs = $derived(files.map(reviewDiff))
  $effect(() => {
    if (open) panel = ''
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
    const seq = ++request
    const { fallback, calls } = evidence
    files = []
    loading = true
    try {
      if (!app.id || !calls.length || calls.some((id) => !id)) throw new Error()
      const result = await invoke<ReviewFile[]>('review_changes', { id: app.id, calls })
      if (seq === request) files = result.length ? result : fallback
    } catch {
      if (seq === request) files = fallback
    } finally {
      if (seq === request) loading = false
    }
  }
  function show(next: 'changes' | 'tests') {
    if (undoing) return
    info = ''
    panel = panel === next ? '' : next
    if (panel) onopen()
    if (panel === 'changes') {
      selected = 0
      void load()
    }
  }
  async function undo(f: ReviewFile) {
    const { id } = app
    if (!id || !f.token || undoing || app.busy) return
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
      if (id !== app.id || app.busy || f !== file) return
      await invoke('undo_change', { id, calls: evidence.calls, token: f.token })
      await load()
    } catch {
      await load()
      info = t('无法安全撤销，文件未被覆盖。', 'Could not safely undo. Nothing was overwritten.')
    } finally {
      undoing = false
    }
  }
  function quote(f: ReviewFile, n: number, kind: string, text: string) {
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

{#if evidence.fallback.length || evidence.tests.length}
  <div class="review-tools">
    {#if evidence.fallback.length}
      <button
        class="review-toggle fold-toggle"
        aria-expanded={panel === 'changes'}
        onclick={() => show('changes')}
      >
        <FileDiff size={14} />
        <span>{t('本轮改动', 'Changes')} {evidence.fallback.length}</span>
        <span class="arrow"><ChevronDown size={13} /></span>
      </button>
    {/if}
    {#if evidence.tests.length}
      <button
        class:failed
        class:passed={!!passed}
        class="test-toggle fold-toggle"
        aria-expanded={panel === 'tests'}
        onclick={() => show('tests')}
      >
        <FlaskConical size={14} />
        <span>
          {failed
            ? t('测试失败', 'Tests failed')
            : passed
              ? t('通过 ' + passed + ' 项', passed + ' passed')
              : t('测试记录', 'Test runs')}
        </span>
        <span class="arrow"><ChevronDown size={13} /></span>
      </button>
    {/if}
  </div>
  {#if panel}
    <div class="review-panel">
      {#if panel === 'tests'}
        {#each evidence.tests as test}
          <div class="test-result">
            <code>{test.cmd}</code>
            <pre>{test.text || t('没有可核实的输出', 'No recorded output')}</pre>
          </div>
        {/each}
      {:else if loading}
        <div class="note">{t('正在核对改动…', 'Checking changes…')}</div>
      {:else}
        {#each files as f, i}
          {@const diff = diffs[i]}
          <div class="file-row">
            <button
              class="file"
              title={f.path}
              aria-expanded={i === selected}
              onclick={() => {
                selected = i === selected ? -1 : i
                info = ''
              }}
              disabled={undoing}
            >
              <ChevronRight size={13} /><span class="ellipsis">{pathName(f.path)}</span>
              {#if f.calls.length > 1}<small>×{f.calls.length}</small>{/if}
              {#if diff}<span class="plus">+{diff.added}</span><span class="minus">
                  −{diff.removed}
                </span>{/if}
            </button>
            {#if f.token && diff && !diff.limited && i === selected}
              <button
                class="undo"
                title={t('撤销该文件的本轮改动', 'Undo changes to this file')}
                aria-label={t('撤销文件改动', 'Undo file changes')}
                disabled={undoing || app.busy}
                onclick={() => undo(f)}
              >
                <Undo2 size={14} />
              </button>
            {/if}
          </div>
          {#if selected === i}
            {#if reason(f.status)}<div class="note">{reason(f.status)}</div>{/if}
            {#if diff}
              <div class="hunks">
                {#each diff.lines as line}
                  {#if line}
                    <button
                      class="diff-line"
                      class:add={line.kind === '+'}
                      class:del={line.kind === '-'}
                      title={t('引用此行追问', 'Quote this line')}
                      onclick={() => quote(f, line.number, line.kind, line.text)}
                    >
                      <span class="num">{line.number}</span><span>{line.kind}</span><code>
                        {line.text}
                      </code><Quote size={12} />
                    </button>
                  {:else}<div class="gap">···</div>{/if}
                {/each}
              </div>
            {/if}
            {#if diff?.limited || (!diff && f.after != null)}<div class="note">
                {t(
                  '差异过大，请展开执行过程查看。',
                  'Large diff. Inspect the individual calls for details.',
                )}
              </div>{/if}
          {/if}
        {/each}
        {#if info}<div class="note" role="status">{info}</div>{/if}
      {/if}
    </div>
  {/if}
{/if}

<style>
  .file-row,
  .file {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .review-tools {
    display: flex;
    flex-wrap: wrap;
    align-content: start;
    color: var(--muted);
    font: var(--fold-font);
  }
  .review-tools .fold-toggle > :global(svg) {
    margin-inline-end: 5px;
  }
  :where(.review-panel) button {
    font: inherit;
    color: inherit;
    gap: 5px;
    padding: 0 4px;
    border-radius: 5px;
    min-height: 22px;
  }
  .review-panel button:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .review-panel {
    grid-column: 1/-1;
    overflow: auto;
    max-height: calc(50dvh - 34px);
    min-width: 0;
    min-height: 0;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--panel);
    margin-top: 6px;
    font-size: 13px;
  }
  .file-row,
  .test-result {
    padding: 6px 10px;
  }
  .file-row:not(:first-child),
  .test-result + .test-result {
    border-top: 1px solid var(--line);
  }
  .file {
    justify-content: flex-start;
    flex: 1;
    min-height: 26px;
  }
  .file .ellipsis {
    margin-right: auto;
  }
  .file[aria-expanded='true'] :global(svg) {
    transform: rotate(90deg);
  }
  .file small,
  .note,
  .num,
  .gap {
    font-size: 12px;
    color: var(--muted);
  }
  .gap {
    text-align: center;
  }
  .undo {
    color: var(--muted);
  }
  .undo:disabled {
    opacity: 0.4;
  }
  .note {
    padding: 5px 14px 9px;
  }
  .plus,
  .passed > :global(svg),
  .add > span {
    color: var(--green);
  }
  .minus,
  .failed > :global(svg),
  .del > span {
    color: var(--red);
  }
  .test-result,
  .test-result pre,
  .diff-line,
  .diff-line code {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font: 12px/19px var(--mono);
  }
  .test-result pre {
    color: var(--muted);
    margin: 4px 0;
  }
  .hunks {
    padding-bottom: 7px;
  }
  .diff-line {
    display: grid;
    grid-template-columns: 4.5ch 1ch 1fr 14px;
    text-align: left;
    align-items: baseline;
    width: 100%;
    padding: 1px 10px;
    border-radius: 0;
    gap: 8px;
    min-height: 20px;
    tab-size: 2;
  }
  .diff-line code {
    min-width: 0;
  }
  .diff-line :global(svg) {
    opacity: 0;
    color: var(--muted);
  }
  .diff-line:is(:hover, :focus-visible) :global(svg) {
    opacity: 1;
  }
  .num {
    text-align: right;
    font: inherit;
    opacity: 0.72;
  }
  .add {
    background: color-mix(in srgb, var(--green) 9%, transparent);
  }
  .del {
    background: color-mix(in srgb, var(--red) 8%, transparent);
  }
</style>
