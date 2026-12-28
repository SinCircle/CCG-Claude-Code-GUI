<script lang="ts">
  import { untrack, type Snippet } from 'svelte'
  import type { DocumentTab } from './documentTab.svelte'
  import type { Preview } from './documentTypes'
  import { invoke } from '@tauri-apps/api/core'
  import { FolderOpen, RotateCw, Copy, Check, WrapText, Hash } from 'lucide-svelte'
  import { documentError, t, ui } from './session.svelte'
  import Markdown from './fold/Markdown.svelte'
  import { fileLanguage } from './syntax'
  import { lineCount, numberedSource, wrapLimit } from './numberedSource'

  let { tab, cwd, expandPanel }: { tab: DocumentTab; cwd: string; expandPanel: Snippet } = $props()
  const path = $derived(tab.path)
  const active = $derived(ui.app.side === tab)
  let file = $state.raw<Preview>()
  let error = $state('')
  let reload = $state(0)
  let copied = $state('')
  let source = $state(false)
  let wrap = $state<boolean>()
  let target = $state.raw<{ line: number }>()
  let lineInput: HTMLInputElement | undefined = $state()
  let area: HTMLElement
  const markdown = $derived(
    file?.kind === 'text' && /\.md(?:own|x|arkdown)?$/i.test(file.path) && file.content.length < 180000,
  )
  const location = $derived(file?.path || path)
  const code = $derived.by(() => {
    if (file?.kind !== 'text' || !file.content || (markdown && !source)) return
    return {
      language: fileLanguage(file.path) || '',
      text: file.content,
      count: lineCount(file.content),
    }
  })
  const wrapping = $derived(!!code && code.count <= wrapLimit && (wrap ?? !code.language))
  function jump(line: number) {
    if (code && Number.isSafeInteger(line) && line >= 1 && line <= code.count) target = { line }
  }
  function goToLine(event: KeyboardEvent) {
    if (!active || event.defaultPrevented || event.isComposing || ui.app.panel) return
    if (
      event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'g' &&
      lineInput
    ) {
      event.preventDefault()
      lineInput.focus()
      lineInput.select()
    }
  }
  function lineKey(event: KeyboardEvent & { currentTarget: HTMLInputElement }) {
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
    event.preventDefault()
    if (event.key === 'Enter') {
      if (!event.currentTarget.reportValidity()) return
      jump(Number(event.currentTarget.value))
    }
    event.currentTarget.blur()
  }
  async function copy() {
    const value = location
    try {
      await navigator.clipboard.writeText(value)
      copied = value
      setTimeout(() => {
        if (copied === value) copied = ''
      }, 1400)
    } catch {
      ui.app.fail(t('无法复制路径。', 'Could not copy path.'))
    }
  }
  $effect(() => {
    void reload
    let stale = false
    const initial = tab.takePreview()
    const line = tab.request.line
    // A second link to an unchanged file should leave the current preview,
    // wrapping and reading position intact unless it asks for a line.
    const previous = untrack(() => file)
    if (
      initial &&
      previous?.kind === initial.kind &&
      previous.content === initial.content &&
      !untrack(() => error)
    ) {
      if (line) {
        source = true
        target = { line }
      }
      return
    }
    file = initial
    target = line ? { line } : undefined
    source = !!line
    wrap = undefined
    error = ''
    if (area) area.scrollTop = area.scrollLeft = 0
    if (initial) return
    invoke<Preview>('preview_document', { path, cwd })
      .then((result) => {
        if (!stale) file = result
      })
      .catch((e) => {
        if (!stale) error = String(e)
      })
    return () => {
      stale = true
    }
  })
</script>

<svelte:window onkeydown={goToLine} />

<div class="preview">
  <div class="tools">
    <span class="ellipsis" title={location} data-file-path={location}>
      <bdi dir="ltr">{location}</bdi>
    </span>
    {#if markdown}<button onclick={() => (source = !source)}>
        {source ? t('预览', 'Preview') : t('源文', 'Source')}
      </button>{/if}
    {#if code}
      <label class="line-jump" title={t('转到行', 'Go to line') + ' (Ctrl+G)'}>
        <Hash size={12} />
        <input
          bind:this={lineInput}
          type="text"
          inputmode="numeric"
          pattern="[1-9][0-9]*"
          maxlength="7"
          style:width={Math.max(2, String(code.count).length) + 'ch'}
          aria-label={t('转到行', 'Go to line')}
          value={target?.line ?? ''}
          placeholder="–"
          onfocus={(e) => e.currentTarget.select()}
          oninput={(e) =>
            e.currentTarget.setCustomValidity(
              Number(e.currentTarget.value) > code!.count ? t('行号超出范围', 'Line out of range') : '',
            )}
          onkeydown={lineKey}
          onblur={(e) => {
            e.currentTarget.value = String(target?.line ?? '')
            e.currentTarget.setCustomValidity('')
          }}
        />
        / {code.count}
      </label>
    {/if}
    {#if code && code.count <= wrapLimit}
      <button
        class="icon wrap-toggle"
        class:selected={wrapping}
        aria-pressed={wrapping}
        aria-label={t('自动换行', 'Word wrap')}
        title={wrapping ? t('关闭自动换行', 'Disable word wrap') : t('开启自动换行', 'Enable word wrap')}
        onclick={() => (wrap = !wrapping)}
      >
        <WrapText size={15} />
      </button>
    {/if}
    <button class="icon" title={t('重新加载', 'Reload')} onclick={() => reload++}>
      <RotateCw size={14} />
    </button>
    <button class="icon" title={t('复制路径', 'Copy path')} onclick={copy}>
      {#if copied === location}<Check size={14} />{:else}<Copy size={14} />{/if}
    </button>
    <button
      class="icon"
      title={t('在资源管理器中显示', 'Show in Explorer')}
      onclick={() => ui.app.revealDocument(path)}
    >
      <FolderOpen size={15} />
    </button>
    {#if active}{@render expandPanel()}{/if}
  </div>
  <div class="body" class:code={!!code} class:pdf={file?.kind === 'pdf'} bind:this={area}>
    {#if error}<p>{documentError(error)}</p>
    {:else if !file}<p class="pending">{t('正在读取…', 'Loading…')}</p>
    {:else if file.kind === 'image'}<button type="button" data-zoomable class="picture">
        <img
          src={file.content}
          alt={file.path}
          data-image-path={file.path}
          onerror={() => (error = 'read_failed')}
        />
      </button>
    {:else if file.kind === 'pdf'}
      {#await import('./PdfPreview.svelte') then viewer}
        {#key file}<viewer.default content={file.content} />{/key}
      {:catch}<p>{documentError('read_failed')}</p>{/await}
    {:else if markdown && !source}
      <Markdown text={file.content} lang={ui.app.lang} {cwd} />
    {:else if code}
      <pre
        class="document-source syntax"
        class:wrap={wrapping}
        use:numberedSource={{ ...code, target, wrap: wrapping, select: jump }}></pre>
    {:else if file.kind === 'text'}
      <p>{t('空文件', 'Empty file')}</p>
    {:else}
      <p>{documentError(file.kind)}</p>
      <button class="reveal" onclick={() => ui.app.revealDocument(path)}>
        <FolderOpen size={15} />{t('在资源管理器中显示', 'Show in Explorer')}
      </button>
    {/if}
  </div>
</div>

<style>
  .preview {
    display: flex;
    min-width: 0;
    min-height: 0;
    flex: 1;
    flex-direction: column;
    width: 100%;
    height: 100%;
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 2px;
    min-height: 40px;
    padding: 4px 13px;
    border-bottom: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
  }
  .tools span {
    flex: 1;
    direction: rtl;
    text-align: left;
    user-select: text;
  }
  .tools button {
    padding: 5px;
  }
  .line-jump {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border-radius: 7px;
    padding: 4px 6px;
    font-variant-numeric: tabular-nums;
    cursor: text;
    white-space: nowrap;
  }
  .line-jump:hover,
  .line-jump:focus-within {
    background: var(--hover);
  }
  .line-jump:focus-within {
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .line-jump input {
    background: none;
    font: inherit;
    color: var(--ink);
    text-align: right;
    padding: 0;
    outline: none;
    border: none;
    min-width: 0;
  }
  .body {
    flex: 1;
    overflow: auto;
    min-width: 0;
    min-height: 0;
    padding: 17px 19px 28px;
    user-select: text;
  }
  .body.pdf {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding: 0;
  }
  p {
    color: var(--muted);
    font-size: 13px;
  }
  .pending {
    animation: appear 0.15s 0.16s backwards;
  }
  .reveal {
    padding: 5px 8px;
    margin-left: -8px;
    font-size: 13px;
  }
  .document-source {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font: 12.5px/1.7 var(--mono);
    tab-size: 4;
    margin: 0;
  }
  .body.code {
    padding-inline: 0;
  }
  .syntax {
    position: relative;
    isolation: isolate;
    --numbers: calc(var(--digits, 2) * 1ch + 30px);
    /* Keep the destination distinct from links, hover and syntax colors. */
    --target-fill: color-mix(in srgb, light-dark(#ffc20a, #a57b09) 22%, var(--bg));
    --target-ink: light-dark(#775300, #f7d46c);
    --target-rail: light-dark(#b27b00, #efbd42);
    line-height: 21px;
    width: max-content;
    min-width: 100%;
    padding-inline: var(--numbers) 18px;
    white-space: pre;
    overflow-wrap: normal;
    font-variant-ligatures: none;
  }
  .syntax:global([data-target-line])::before {
    content: '';
    position: absolute;
    z-index: -1;
    inset-inline: 0;
    top: var(--line-y);
    height: var(--line-height);
    background: var(--target-fill);
    pointer-events: none;
  }
  .syntax.wrap {
    width: 100%;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .syntax :global(.line-number) {
    display: inline-block;
    position: sticky;
    left: 0;
    z-index: 1;
    margin-left: calc(-1 * var(--numbers));
    width: var(--numbers);
    height: 1lh;
    vertical-align: top;
    font: inherit;
    font-style: normal;
    font-weight: 400;
    color: var(--subtle);
    text-align: right;
    white-space: pre;
    cursor: pointer;
    user-select: none;
  }
  .syntax :global(.line-number)::before,
  .syntax :global(.line-number[data-located])::after {
    content: attr(data-line);
    display: block;
    padding-right: 14px;
    background: var(--bg);
    font-size: 11.5px;
    line-height: inherit;
  }
  .syntax :global(.line-number:hover)::before {
    color: var(--accent-text);
  }
  .syntax :global(.line-number[data-located])::after {
    content: attr(data-located);
    position: absolute;
    inset-inline: 0;
    top: var(--line-offset);
  }
  .syntax :global(.line-number.current)::before,
  .syntax :global(.line-number[data-located])::after {
    height: var(--line-height);
    color: var(--target-ink);
    background: var(--target-fill);
    box-shadow: inset 2px 0 var(--target-rail);
    pointer-events: none;
  }
  .picture,
  .picture:hover {
    display: block;
    max-width: 100%;
    margin: auto;
    cursor: zoom-in;
    background: transparent;
  }
  img {
    display: block;
    margin: auto;
    max-width: 100%;
  }
</style>
