<script lang="ts">
  import { ChevronDown, PanelRightOpen } from 'lucide-svelte'
  import ToolIcon from './ToolIcon.svelte'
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
  import { previewFile } from './preview'
  import ToolInput from './ToolInput.svelte'
  import Copy from './Copy.svelte'
  import { ui } from '../session.svelte'
  const app = $derived(ui.app)
  import { agentAnswer, agentReceipt } from '../agents'

  let {
    item,
    lang,
    active = false,
    preview = false,
    cwd,
    oninspect,
  }: {
    item: Action
    lang: Lang
    active?: boolean
    preview?: boolean
    cwd: string
    oninspect?: () => void
  } = $props()
  let open = $state(false)
  let full = $state(false)
  const zh = $derived(lang === 'zh')
  const input = $derived(toolInput(item))
  const name = $derived(toolName(item.name, lang))
  const rawOutput = $derived(outputText(item.output, lang, item.error))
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
  const file = $derived(preview || glyph === 'Memory' ? previewFile(item, cwd, input) : undefined)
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
  const writeLabel = $derived(
    writing
      ? [zh ? '写入' : name, open ? heading.text : heading.summary].filter(Boolean).join(' ')
      : undefined,
  )
  const copy = $derived(heading.field && !(heading.field === 'description' && input.command))
  const progress = $derived.by(() => {
    const text = item.progress
    if (!text || text === output || text === heading.text) return ''
    if (item.name !== 'Workflow') return text
    const { name, description } = workflowMeta(input)
    if (text === name || text === description || text === input.script) return ''
    if (/^Dynamic workflow "[\s\S]*" completed\.?$/i.test(text)) return zh ? '已完成' : 'Completed'
    return text
  })
  const workflowInfo = $derived.by(() => {
    if (!workflow) return progress || (workflowLaunch(item, rawOutput) ? output : '')
    const state = workflow.state
    const labels = {
      running: ['运行中', 'Running'],
      completed: ['已完成', 'Completed'],
      paused: ['已暂停', 'Paused'],
      stopped: ['已停止', 'Stopped'],
      history: ['历史记录', 'History'],
    }
    const phases = workflow.phases.map((p) => p.title).filter(Boolean)
    return [
      labels[state][zh ? 0 : 1],
      workflow.agents
        ? workflow.agents + (zh ? ' 个子代理' : workflow.agents === 1 ? ' subagent' : ' subagents')
        : '',
      phases.join(' › '),
    ]
      .filter(Boolean)
      .join(' · ')
  })
  const images = $derived(outputImages(item.output))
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
    <div class="data">
      <header><span>{label}</span><Copy {lang} {text} /></header>
      <pre>{full ? text : text.slice(0, 16000)}</pre>
      {#if text.length > 16000 && !full}
        <button type="button" class="more" onclick={() => (full = true)}>
          {zh ? '显示全部内容' : 'Show full content'}
        </button>
      {/if}
    </div>
  {/if}
{/snippet}

<div class="tool" style:margin-left={Math.min(item.depth, 5) * 15 + 'px'}>
  {#if !preview}
    <div class="tool-row">
      <button
        type="button"
        class="line fold-toggle"
        aria-expanded={open}
        aria-label={writeLabel}
        onclick={toggle}
        title={open
          ? undefined
          : (heading.field === 'command' || item.role === 'agentText'
              ? heading.summary
              : heading.text) || (writing ? undefined : name)}
      >
        <span class="icon"><ToolIcon name={glyph} {active} /></span>
        {#if !writing}<span class="name">{name}</span>{/if}
        <span class="detail" class:mono class:destination={!open && path && writeTool(item.name)}>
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
        <span class="arrow"><ChevronDown size={13} /></span>
      </button>
      {#if open && copy}
        <span class="copy"><Copy {lang} text={heading.text} /></span>
      {/if}
      {#if item.name === 'Workflow' && item.toolUseId}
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
          onclick={() => (app.side = 'monitor')}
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
  {#if (open || preview) && item.role !== 'agentText'}
    <div class="body" class:preview>
      {#if item.role === 'tool'}<ToolInput {item} {lang} inline={heading.field} />{/if}
      {#if item.name === 'Workflow' && !item.error}
        {#if workflowInfo}<p class="workflow-progress">{workflowInfo}</p>{/if}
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
      {#each images as src}
        <button type="button" data-zoomable class="picture">
          <img {src} loading="lazy" alt={zh ? '工具返回的图片' : 'Image from tool'} />
        </button>
      {/each}
      {#if !preview && !output && !images.length && !item.progress && !workflowInfo}
        <p>
          {item.error
            ? zh
              ? '未返回结果'
              : 'No result returned'
            : item.done
              ? zh
                ? '已完成，无输出'
                : 'Completed without output'
              : zh
                ? '尚未收到结果'
                : 'No result received'}
        </p>
      {/if}
    </div>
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
  button.line {
    font: var(--fold-font);
    min-height: 22px;
    display: flex;
    align-items: flex-start;
    width: 100%;
    min-width: 0;
    gap: 7px;
    text-align: start;
    padding: 0 5px;
  }
  .icon {
    display: grid;
    place-items: center;
    width: 18px;
    height: 22px;
    flex: none;
  }
  .body.preview {
    padding: 0 0 0 5px;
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
  /* Prefer directory boundaries to hyphens in IDs. A single component
     wider than the row can still wrap, without inserting copyable spaces. */
  .path-part {
    display: inline-block;
    max-width: 100%;
    vertical-align: top;
  }
  .body {
    padding: 3px 6px 8px 24px;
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
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  @media (max-width: 620px) {
    .body {
      padding-left: 8px;
    }
  }
</style>
