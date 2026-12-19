<script lang="ts">
  import { invoke } from '@tauri-apps/api/core'
  import { FolderOpen, RotateCw, Copy, Check, WrapText } from 'lucide-svelte'
  import { t, ui } from './session.svelte'
  import Markdown from './fold/Markdown.svelte'
  import { fileLanguage } from './syntax'
  import { lineCount, numberedSource, wrapLimit } from './numberedSource'

  let { path, cwd }: { path: string; cwd: string } = $props()
  type Preview = {
    path: string
    kind: 'text' | 'image' | 'pdf' | 'docx' | 'large' | 'directory' | 'binary'
    content: string
  }
  let file = $state.raw<Preview>()
  let error = $state('')
  let reload = $state(0)
  let copied = $state('')
  let source = $state(false)
  let wrap = $state(false)
  let area: HTMLElement
  const markdown = $derived(
    file?.kind === 'text' && /\.md(?:own|x|arkdown)?$/i.test(file.path) && file.content.length < 180000,
  )
  const location = $derived(file?.path || path)
  const code = $derived.by(() => {
    if (file?.kind !== 'text' || !file.content || (markdown && !source)) return
    const language = fileLanguage(file.path)
    if (language) return { language, text: file.content, count: lineCount(file.content) }
  })
  function message(code: string) {
    switch (code) {
      case 'invalid_path':
        return t(
          '仅支持本地文件，无法预览网络路径或链接。',
          'Only local files are supported. Network paths and links cannot be previewed.',
        )
      case 'not_found':
        return t(
          '找不到文件，可能已被移动或删除。',
          'File not found. It may have moved or been deleted.',
        )
      case 'access_denied':
        return t('没有读取此文件的权限。', 'Access to this file was denied.')
      case 'large':
        return t('文件过大，无法在此预览。', 'This file is too large to preview.')
      case 'directory':
        return t('这是一个文件夹。', 'This is a folder.')
      case 'binary':
        return t('此文件格式暂不支持预览。', 'Preview is unavailable for this format.')
      default:
        return t('无法读取文件。', 'Unable to read this file.')
    }
  }
  async function reveal() {
    try {
      await invoke('reveal_document', { cwd, path })
    } catch (e) {
      ui.app.fail(message(String(e)))
    }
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
  async function docxText(base64: string) {
    const { unzipSync } = await import('fflate')
    const data = Uint8Array.from(atob(base64), (v) => v.charCodeAt(0))
    const part = 'word/document.xml'
    const xml = unzipSync(data, {
      filter: (entry) => entry.name === part && entry.originalSize <= 8 * 1024 * 1024,
    })[part]
    if (!xml) throw Error('read_failed')
    const text = new TextDecoder().decode(xml)
    if (text.includes('<!DOCTYPE')) throw Error('read_failed')
    const dom = new DOMParser().parseFromString(text, 'application/xml')
    if (dom.querySelector('parsererror')) throw Error('read_failed')
    return Array.from(dom.getElementsByTagNameNS('*', 'p'), (p) =>
      Array.from(p.getElementsByTagNameNS('*', 't'), (n) => n.textContent).join(''),
    ).join('\n')
  }
  $effect(() => {
    void reload
    let stale = false
    file = undefined
    source = false
    wrap = false
    error = ''
    if (area) area.scrollTop = area.scrollLeft = 0
    invoke<Preview>('preview_document', { path, cwd })
      .then(async (result) => {
        if (stale) return
        if (result.kind === 'docx') result.content = await docxText(result.content)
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

<div class="preview">
  <div class="tools">
    <span class="ellipsis" title={location}>{location}</span>
    {#if markdown}<button onclick={() => (source = !source)}>
        {source ? t('预览', 'Preview') : t('源文', 'Source')}
      </button>{/if}
    {#if code && code.count <= wrapLimit}
      <button
        class="icon wrap-toggle"
        class:selected={wrap}
        aria-pressed={wrap}
        aria-label={t('自动换行', 'Word wrap')}
        title={wrap ? t('关闭自动换行', 'Disable word wrap') : t('开启自动换行', 'Enable word wrap')}
        onclick={() => (wrap = !wrap)}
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
    <button class="icon" title={t('在资源管理器中显示', 'Show in Explorer')} onclick={reveal}>
      <FolderOpen size={15} />
    </button>
  </div>
  <div class="body" class:code={!!code} bind:this={area}>
    {#if error}<p>{message(error)}</p>
    {:else if !file}<p class="pending">{t('正在读取…', 'Loading…')}</p>
    {:else if file.kind === 'image'}<button type="button" data-zoomable class="picture">
        <img src={file.content} alt={file.path} onerror={() => (error = 'read_failed')} />
      </button>
    {:else if file.kind === 'pdf'}
      {#await import('./PdfPreview.svelte') then viewer}
        <viewer.default content={file.content} />
      {:catch}<p>{message('read_failed')}</p>{/await}
    {:else if file.kind === 'docx'}
      <small>{t('正文预览', 'Text preview')}</small>
      <div class="docx">{file.content}</div>
    {:else if markdown && !source}
      <Markdown text={file.content} lang={ui.app.lang} />
    {:else if code}
      <pre class="document-source syntax" class:wrap use:numberedSource={code}></pre>
    {:else if file.kind === 'text'}
      {#if file.content}<pre class="document-source">{file.content}</pre>
      {:else}<p>{t('空文件', 'Empty file')}</p>{/if}
    {:else}
      <p>{message(file.kind)}</p>
      <button class="reveal" onclick={reveal}>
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
    unicode-bidi: plaintext;
    user-select: text;
  }
  .tools button {
    padding: 5px;
  }
  .body {
    flex: 1;
    overflow: auto;
    min-width: 0;
    min-height: 0;
    padding: 17px 19px 28px;
    user-select: text;
  }
  p,
  small {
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
    --numbers: calc(var(--digits, 2) * 1ch + 30px);
    line-height: 21px;
    width: max-content;
    min-width: 100%;
    padding-inline: var(--numbers) 18px;
    white-space: pre;
    overflow-wrap: normal;
    font-variant-ligatures: none;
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
    pointer-events: none;
    user-select: none;
  }
  .syntax :global(.line-number)::before {
    content: attr(data-line);
    display: block;
    padding-right: 14px;
    background: var(--bg);
    font-size: 11.5px;
    line-height: inherit;
  }
  .docx {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font: var(--body);
    margin-top: 12px;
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
