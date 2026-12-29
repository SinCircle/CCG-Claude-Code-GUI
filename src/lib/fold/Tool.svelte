<script lang="ts">
  import { ChevronDown, PanelRightOpen } from 'lucide-svelte'
  import RunIcon, { runLabel } from '../RunIcon.svelte'
  import ToolIcon from './ToolIcon.svelte'
  import PreviewFrame from './PreviewFrame.svelte'
  import { outputImages, outputText, type Action, type Lang } from './feed'
  import {
    toolGlyph,
    toolHeading,
    toolInput,
    toolName,
    toolReceipt,
    workflowLaunch,
    writeTool,
  } from './detail'
  import { workflowMeta } from '../workflowMeta'
  import { previewFile, readImageFile } from './preview'
  import { projectImage } from './fileLinks'
  import ToolInput from './ToolInput.svelte'
  import Copy from './Copy.svelte'
  import WrapToggle from './WrapToggle.svelte'
  import { ui } from '../session.svelte'
  const app = $derived(ui.app)
  import { agentAnswer, agentReceipt } from '../agents'
  import type { CommandTarget } from '../jobs'

  let {
    item,
    command,
    lang,
    active = false,
    imagePreview,
    cwd,
    oninspect,
  }: {
    item: Action
    command?: CommandTarget
    lang: Lang
    active?: boolean
    imagePreview?: ReturnType<typeof readImageFile>
    cwd: string
    oninspect?: () => void
  } = $props()
  let open = $state(false)
  let wrap = $state(true)
  let full = $state(false)
  const zh = $derived(lang === 'zh')
  const backgroundLabel = $derived(zh ? '后台运行中' : 'Running in background')
  const input = $derived(toolInput(item))
  const name = $derived(toolName(item.name, lang))
  const compact = $derived(!!imagePreview)
  const image = $derived(imagePreview ?? (open ? readImageFile(item, cwd) : undefined))
  const rawOutput = $derived(outputText(item.output, lang, item.error, !!image))
  const output = $derived.by(() => {
    const text = toolReceipt(item, rawOutput, lang)
    if (item.role !== 'tool' || (item.name !== 'Agent' && item.name !== 'Task')) return text
    if (agentReceipt(item.output)) return zh ? '任务已交给子代理' : 'Sent to subagent'
    return agentAnswer(text)
  })
  const workflow = $derived(
    item.name === 'Workflow' && item.role === 'tool'
      ? app.workflows.find((w) => w.key === item.toolUseId)
      : undefined,
  )
  const goal = $derived(
    workflow?.title || (item.name === 'Workflow' ? workflowMeta(input).description : ''),
  )
  const writing = $derived(item.role === 'tool' && item.name === 'Write')
  const glyph = $derived(toolGlyph(item, input))
  // Only a detached command can keep running after its launcher returns.
  const running = $derived(active || !!command?.background)
  const file = $derived(glyph === 'Memory' ? previewFile(item, cwd, input) : undefined)
  const heading = $derived.by(() => {
    if (item.role === 'agentText')
      return { field: 'answer', text: output, summary: output.slice(0, 175) }
    if (goal) return { field: '', text: goal, summary: goal }
    if (file) {
      const field = input.file_path ? 'file_path' : input.notebook_path ? 'notebook_path' : 'path'
      return { field, text: file.path, summary: file.name }
    }
    return toolHeading(item, input, lang, cwd)
  })
  const path = $derived(['file_path', 'notebook_path', 'path'].includes(heading.field))
  const mono = $derived(open && heading.field === 'command')
  const terminal = $derived(['Bash', 'PowerShell', 'Monitor'].includes(item.name))
  const writeLabel = $derived(
    writing
      ? [zh ? '写入' : name, open ? heading.text : heading.summary].filter(Boolean).join(' ')
      : undefined,
  )
  const progress = $derived.by(() => {
    const text = item.progress
    if (!text || text === output || text === heading.text) return ''
    if (item.name !== 'Workflow') return text
    const { name, description } = workflowMeta(input)
    if (text === name || text === description || text === input.script) return ''
    if (/^Dynamic workflow "[\s\S]*" completed\.?$/i.test(text)) return zh ? '已完成' : 'Completed'
    return text
  })
  // Keep the copy action with the result. The expanded heading remains
  // selectable, including when it wraps over several lines.
  const copyHeading = $derived(
    heading.field &&
      !(heading.field === 'description' && input.command) &&
      (item.role === 'agentText' || (!output && !progress)),
  )
  const workflowInfo = $derived.by(() => {
    if (!workflow) return progress || (workflowLaunch(item, rawOutput) ? output : '')
    const phases = workflow.phases.map((p) => p.title).filter(Boolean)
    return [
      runLabel(workflow.state, lang),
      workflow.agents
        ? workflow.agents + (zh ? ' 个子代理' : workflow.agents === 1 ? ' subagent' : ' subagents')
        : '',
      phases.join(' › '),
    ]
      .filter(Boolean)
      .join(' · ')
  })
  // Prefer Claude's exact snapshot. Archived tool fields can be shortened,
  // so an open Read may need the current, project-local image instead.
  let broken = $state.raw<string[]>([])
  const receipt = $derived(item.output)
  const snapshots = $derived(outputImages(receipt).filter((src) => !broken.includes(src)))
  // Feed replaces an Action on summary/progress updates. Only a change
  // to the image source should invalidate an in-flight or displayed read.
  const localPath = $derived(image && !snapshots.length ? image.path : undefined)
  let fallback = $state.raw<{ src?: string }>()
  $effect.pre(() => {
    fallback = undefined
    if (!localPath) return
    let current = true
    void projectImage(cwd, localPath)
      .catch(() => undefined)
      .then((src) => {
        if (current) fallback = { src }
      })
    return () => {
      current = false
    }
  })
  const images = $derived(fallback?.src ? [fallback.src] : snapshots)
  function unavailable(src: string) {
    if (fallback?.src === src) fallback = {}
    else if (snapshots.includes(src)) broken = [...broken, src]
  }
  function inspectMonitor() {
    const job = app.jobs.find((job) => job.monitor && (job.toolUseId || job.id) === item.toolUseId)
    app.openTasks('monitor', job?.id)
  }
  function toggle(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    // Dragging over the expanded value also fires a pointer click. Keep the
    // selection intact, but always let Enter and Space toggle the button.
    if (open && event.detail) {
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode))
        return
    }
    if (!open) oninspect?.()
    open = !open
  }
</script>

{#snippet details(label: string, text: string)}
  {#if text}
    <div class="data" data-copy-block>
      <header><span>{label}</span><Copy {lang} {text} /></header>
      <pre class:terminal={terminal && !item.error}>{full ? text : text.slice(0, 16000)}</pre>
      {#if text.length > 16000 && !full}
        <button type="button" class="more" onclick={() => (full = true)}>
          {zh ? '显示全部内容' : 'Show full content'}
        </button>
      {/if}
    </div>
  {/if}
{/snippet}

<div
  class="tool"
  data-call={item.toolUseId}
  data-tool-name={item.name}
  style:margin-left={Math.min(item.depth, 5) * 15 + 'px'}
>
  {#if !compact}
    <div class="tool-row" data-copy-block>
      <button
        type="button"
        class="line fold-toggle"
        aria-expanded={open}
        aria-busy={running || undefined}
        aria-label={writeLabel}
        onclick={toggle}
        title={open
          ? undefined
          : (heading.field === 'command' || item.role === 'agentText'
              ? heading.summary
              : heading.text) || (writing ? undefined : name)}
      >
        <span class="arrow"><ChevronDown size={13} /></span>
        <span class="icon"><ToolIcon name={glyph} active={running} /></span>
        {#if !writing}<span class="name">{name}</span>{/if}
        <span
          class="detail"
          class:mono
          class:wrap={mono && wrap}
          class:destination={!open && path && writeTool(item.name)}
        >
          {#if writing && !heading.text}
            {item.done || item.error
              ? zh
                ? '文件路径不可用'
                : 'File path unavailable'
              : zh
                ? '等待文件路径'
                : 'Waiting for file path'}
          {:else if open && path}
            {#each heading.text.split(/(?<=[\\/])(?=[^\\/])/) as part}<span class="path-part">
                {part}
              </span>{/each}
          {:else if !open && path && writeTool(item.name)}
            <bdi>{heading.summary}</bdi>
          {:else}
            {open ? heading.text : heading.summary}
          {/if}
        </span>
      </button>
      {#if mono}
        <span class="wrap-control"><WrapToggle {lang} bind:wrap /></span>
      {/if}
      {#if open && copyHeading}
        <span class="copy"><Copy {lang} text={heading.text} /></span>
      {/if}
      {#if command}
        {@const inspect = command.background
          ? zh
            ? '查看后台命令'
            : 'View background command'
          : zh
            ? '查看命令输出'
            : 'View command output'}
        <button
          type="button"
          class="inspect command"
          title={inspect}
          aria-label={inspect}
          onclick={() => app.openTasks('commands', command.id)}
        >
          {#if command.background}<span>{backgroundLabel}</span>{/if}
          <PanelRightOpen size={15} />
        </button>
      {:else if item.name === 'Workflow' && item.toolUseId}
        <button
          type="button"
          class="inspect"
          title={zh ? '查看工作流' : 'View workflow'}
          aria-label={zh ? '查看工作流' : 'View workflow'}
          onclick={() => app.openWorkflow(item.toolUseId!)}
        >
          <PanelRightOpen size={15} />
        </button>
      {:else if item.name === 'Monitor'}
        <button
          type="button"
          class="inspect"
          title={zh ? '查看监控' : 'View monitor'}
          aria-label={zh ? '查看监控' : 'View monitor'}
          onclick={inspectMonitor}
        >
          <PanelRightOpen size={15} />
        </button>
      {:else if item.toolUseId && (item.name === 'Agent' || item.name === 'Task')}
        <button
          type="button"
          class="inspect"
          title={zh ? '查看子代理' : 'View subagent'}
          aria-label={zh ? '查看子代理' : 'View subagent'}
          onclick={() => app.openAgent(item.toolUseId)}
        >
          <PanelRightOpen size={15} />
        </button>
      {/if}
    </div>
  {/if}
  {#snippet toolBody()}
    <div class="body" class:compact aria-busy={compact && !!localPath && !fallback}>
      {#if !compact}
        {#if item.role === 'tool'}<ToolInput {item} {lang} inline={heading.field} />{/if}
        {#if item.name === 'Workflow' && !item.error}
          {#if workflowInfo}
            <p class="workflow-progress">
              {#if workflow}<RunIcon
                  state={workflow.state}
                  label={runLabel(workflow.state, lang)}
                />{/if}
              <span>{workflowInfo}</span>
            </p>
          {/if}
          {#if output && !workflowLaunch(item, rawOutput) && output !== heading.text && output !== progress}{@render details(
              zh ? '结果' : 'Result',
              output,
            )}{/if}
        {:else}
          {#if progress}
            {@render details(zh ? '进度' : 'Progress', progress)}
          {/if}
          {#if output}
            {@render details(zh ? '结果' : 'Output', output)}
          {/if}
        {/if}
      {/if}
      {#each images as src}
        <button
          type="button"
          data-zoomable
          class="picture"
          class:inline-image={!!image}
          data-file-path={image?.path}
          aria-label={(zh ? '放大图片' : 'Enlarge image') + (image ? ' ' + image.name : '')}
          title={fallback ? (zh ? '当前文件预览' : 'Current file preview') : undefined}
        >
          <img
            {src}
            decoding="async"
            onerror={() => unavailable(src)}
            loading={compact ? 'eager' : 'lazy'}
            alt={image?.name || (zh ? '工具返回的图片' : 'Image from tool')}
          />
        </button>
      {/each}
      {#if image && !compact && fallback && !fallback.src}
        <p>{zh ? '图片无法预览' : 'Image unavailable'}</p>
      {:else if !compact && !image && !output && !images.length && !item.progress && !workflowInfo}
        {#if item.error}
          <p>{zh ? '未返回结果' : 'No result returned'}</p>
        {:else if command?.background}
          <p>{backgroundLabel}</p>
        {:else if !command && item.done}
          <p>{zh ? '已完成，无输出' : 'Completed without output'}</p>
        {:else if !command}
          <p>{zh ? '尚未收到结果' : 'No result received'}</p>
        {/if}
      {/if}
    </div>
  {/snippet}
  {#if item.role !== 'agentText'}
    {#if compact}
      {@render toolBody()}
    {:else}
      <PreviewFrame local visible={open}>{@render toolBody()}</PreviewFrame>
    {/if}
  {/if}
</div>

<style>
  .tool {
    min-width: 0;
    color: var(--muted);
    font: 13.5px/1.55 var(--sans);
  }
  .tool-row {
    display: flex;
    gap: 3px;
    align-items: flex-start;
  }
  .copy,
  .wrap-control,
  .inspect {
    display: grid;
    place-items: center;
    height: 28px;
    margin-block: -3px;
    flex: none;
  }
  .inspect {
    width: 28px;
  }
  .inspect.command {
    display: flex;
    width: auto;
    font: 12.5px/20px var(--sans);
    padding-inline: 6px;
  }
  @container (width < 440px) {
    .inspect.command span {
      display: none;
    }
  }
  button.line {
    font: var(--fold-font);
    min-height: 22px;
    display: flex;
    align-items: flex-start;
    min-width: 0;
    gap: 7px;
    text-align: start;
    margin-inline-start: -7px;
    padding: 0 5px 0 2px;
    width: calc(100% + 7px);
    max-width: calc(100% + 7px);
  }
  .line > .arrow {
    margin-inline-end: -4px;
  }
  .icon {
    display: grid;
    place-items: center;
    width: 18px;
    height: 22px;
    flex: none;
  }
  .name,
  .detail {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .name {
    font-weight: 500;
    flex-shrink: 0;
    max-width: 45%;
  }
  .detail {
    flex: 1;
    min-width: 0;
  }
  .destination {
    /* On replay the path is in the row. Truncate its parent directories first. */
    direction: rtl;
    text-align: left;
  }
  .mono {
    font: 12.5px/22px var(--mono);
  }
  .line[aria-expanded='true'] :is(.name, .detail) {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    text-overflow: clip;
    overflow: visible;
    tab-size: 4;
  }
  .line[aria-expanded='true'] .detail {
    user-select: text;
  }
  .line[aria-expanded='true'] .mono:not(.wrap),
  pre.terminal {
    white-space: pre;
    overflow-wrap: normal;
    overflow: auto;
  }
  /* Prefer directory boundaries to hyphens in IDs. A single component
     wider than the row can still wrap, without inserting copyable spaces. */
  .path-part {
    display: inline-block;
    max-width: 100%;
    vertical-align: top;
  }
  .body {
    padding: 3px 6px 8px 37px;
    min-width: 0;
  }
  .body:empty {
    display: none;
  }
  .picture,
  .picture:hover {
    display: block;
    max-width: 100%;
    cursor: zoom-in;
    background: transparent;
  }
  .body.compact {
    padding: 0;
  }
  .body.compact[aria-busy='true'] {
    display: block;
    height: var(--preview-height);
  }
  .compact img {
    max-height: min(28vh, 180px);
    outline: 1px solid var(--line);
    outline-offset: -1px;
  }
  img {
    display: block;
    max-width: 100%;
    max-height: 360px;
    object-fit: contain;
    margin: 6px 0;
    border-radius: 8px;
  }
  .data {
    background: color-mix(in srgb, var(--hover) 70%, transparent);
    border-radius: 9px;
    padding: 4px 6px 4px 11px;
    margin: 4px 0;
    min-width: 0;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12px;
    color: var(--muted);
    user-select: none;
  }
  pre {
    margin: 2px 2px 6px 0;
    white-space: pre-wrap;
    overflow: auto;
    max-height: 310px;
    font: 12px/1.6 var(--mono);
    overflow-wrap: anywhere;
    user-select: text;
    color: var(--ink);
  }
  .more {
    background: none;
    border: none;
    font-size: 12px;
    color: var(--muted);
    padding: 4px 0;
    cursor: pointer;
  }
  .more:hover {
    color: var(--ink);
  }
  p {
    margin: 4px 0;
    font-size: 12px;
  }
  .workflow-progress {
    display: flex;
    align-items: start;
    gap: 6px;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  @media (max-width: 620px) {
    .body {
      padding-left: 8px;
    }
  }
</style>
