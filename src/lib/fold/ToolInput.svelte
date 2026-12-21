<script lang="ts">
  import { ChevronRight, FileText, Terminal } from 'lucide-svelte'
  import { workflowMeta } from '../workflowMeta'
  import { formatValue, printable, type Action, type Lang } from './feed'
  import { toolInput, writeTool } from './detail'
  import Copy from './Copy.svelte'
  import Changes from './Changes.svelte'
  import type { writePreview } from './preview'
  import Markdown from './Markdown.svelte'

  let {
    item,
    lang,
    review = false,
    preview,
    inline = '',
  }: {
    item: Action
    lang: Lang
    review?: boolean
    preview?: ReturnType<typeof writePreview>
    inline?: string
  } = $props()
  const zh = $derived(lang === 'zh')
  const input = $derived(toolInput(item))
  const shown = $derived(review ? '' : inline)
  const workflow = $derived(item.name === 'Workflow' ? workflowMeta(input) : null)
  const script = $derived(workflow && typeof input.script === 'string' ? input.script : '')
  const scriptPath = $derived(workflow && typeof input.scriptPath === 'string' ? input.scriptPath : '')
  const fileKey = $derived(input.file_path != null ? 'file_path' : 'notebook_path')
  const file = $derived(printable(input[fileKey]))
  const shell = $derived(item.name === 'Bash' || item.name === 'PowerShell' || item.name === 'Monitor')
  const edit = $derived(writeTool(item.name))
  const command = $derived(shell ? printable(input.command) : '')
  const plan = $derived(item.name === 'ExitPlanMode' ? printable(input.plan) : '')
  const questions = $derived(
    item.name === 'AskUserQuestion' && Array.isArray(input.questions) ? input.questions : [],
  )
  const labels: Record<string, [string, string]> = {
    description: ['说明', 'Description'],
    prompt: ['指令', 'Prompt'],
    pattern: ['匹配模式', 'Pattern'],
    path: ['路径', 'Path'],
    query: ['搜索', 'Query'],
    url: ['网址', 'URL'],
    timeout: ['超时 (ms)', 'Timeout (ms)'],
    offset: ['起始行', 'Offset'],
    limit: ['行数', 'Limit'],
    run_in_background: ['后台运行', 'Run in background'],
    replace_all: ['全部替换', 'Replace all'],
    dangerouslyDisableSandbox: ['禁用沙箱', 'Disable sandbox'],
    allowedPrompts: ['计划申请的权限', 'Requested permissions'],
    skill: ['技能', 'Skill'],
    args: ['参数', 'Arguments'],
    edit_mode: ['编辑方式', 'Edit mode'],
    cell_id: ['单元格', 'Cell'],
    notebook_path: ['笔记本', 'Notebook'],
    working_directory: ['工作目录', 'Working directory'],
    cwd: ['工作目录', 'Working directory'],
    subagent_type: ['子代理', 'Agent type'],
    model: ['模型', 'Model'],
    value: ['参数', 'Value'],
    todos: ['待办', 'Tasks'],
    answers: ['回答', 'Answers'],
    task_id: ['任务', 'Task'],
    resumeFromRunId: ['从此运行恢复', 'Resume from run'],
    status: ['状态', 'Status'],
    subject: ['主题', 'Subject'],
    tool: ['工具', 'Tool'],
  }
  const fields = $derived.by(() => {
    // Approval is the point where exact inputs matter. The activity view
    // already describes the action and has a dedicated viewer for each result.
    if (workflow && !review) return []
    const visible = new Set<string>()
    if (!review) {
      if (shown) visible.add(shown)
      for (const k of [
        'description',
        'resumeFromRunId',
        'task_id',
        'timeout',
        'run_in_background',
        'name',
        'model',
        'subagent_type',
        'skill',
        'allowedPrompts',
      ])
        visible.add(k)
      if (item.name === 'Task' || item.name === 'Agent') visible.add('prompt')
    }
    if (workflow) {
      if (script) visible.add('script')
      if (scriptPath) visible.add('scriptPath')
      if (workflow.name === input.name && !scriptPath) visible.add('name')
    }
    if (item.name === 'Skill' && (input.args == null || input.args === '')) visible.add('args')
    if (file) visible.add(fileKey)
    if (command) visible.add('command')
    if (plan) visible.add('plan')
    if (questions.length) visible.add('questions')
    if (edit) {
      if (item.name === 'MultiEdit') visible.add('edits')
      else for (const k of ['old_string', 'new_string', 'content', 'new_source']) visible.add(k)
    }
    const fields = Object.entries(input).filter(
      ([key, value]) =>
        !visible.has(key) &&
        (review ||
          (Object.hasOwn(labels, key) && value != null && value !== '' && typeof value !== 'object')),
    )
    if (review && item.name === 'MultiEdit' && Array.isArray(input.edits)) {
      for (const [i, edit] of input.edits.entries()) {
        if (!edit || typeof edit !== 'object') continue
        const extra = Object.entries(edit).filter(
          ([key]) => key !== 'old_string' && key !== 'new_string',
        )
        for (const [key, value] of extra) {
          fields.push([(zh ? '编辑 ' : 'Edit ') + (i + 1) + ' · ' + label(key), value])
        }
      }
    }
    return fields
  })
  function label(key: string) {
    if (workflow && key === 'name') return zh ? '指定名称' : 'Requested name'
    if (workflow && key === 'description') return zh ? '说明（已忽略）' : 'Description (ignored)'
    if (workflow && key === 'title') return zh ? '标题（已忽略）' : 'Title (ignored)'
    return labels[key]?.[zh ? 0 : 1] ?? key
  }
</script>

{#if workflow && review}
  <div class="workflow">
    {#if review && workflow.name}<strong>{workflow.name}</strong>{/if}
    {#if workflow.description}<p>{workflow.description}</p>{/if}
    {#if workflow.phases.length}
      <ol aria-label={zh ? '工作流阶段' : 'Workflow phases'}>
        {#each workflow.phases as phase, i}
          <li>
            {#if i}<ChevronRight size={12} />{/if}<span>{phase}</span>
          </li>
        {/each}
      </ol>
    {/if}
    {#if scriptPath}
      <div class="path">
        <FileText size={14} /><code>{scriptPath}</code><Copy {lang} text={scriptPath} />
      </div>
    {/if}
    {#if script}
      <div class="source">
        <details open={review && !workflow.name && !scriptPath}>
          <summary>
            <ChevronRight size={13} />
            {scriptPath
              ? zh
                ? '未使用的内联脚本'
                : 'Unused inline script'
              : zh
                ? '查看脚本'
                : 'Review script'}
          </summary>
          <pre dir="ltr">{script}</pre>
        </details>
        <Copy {lang} text={script} />
      </div>
    {/if}
  </div>
{/if}
{#if file && shown !== fileKey}
  <div class="path"><FileText size={14} /><code>{file}</code><Copy {lang} text={file} /></div>
{/if}
{#if command && shown !== 'command'}
  <div class="command" class:review>
    {#if review}<Terminal size={15} />{/if}
    <pre dir="ltr">{command}</pre>
    <Copy {lang} text={command} />
  </div>
{:else if edit}
  {#if item.name === 'Write' && input.content === ''}
    <p class="alert">
      {review
        ? zh
          ? '将写入空文件。已有文件内容会被清空。'
          : 'This writes an empty file and clears existing content.'
        : zh
          ? '文件内容为空'
          : 'Empty file content'}
    </p>
  {:else}
    <Changes {lang} {item} {preview} />
  {/if}
{:else if plan}
  <div class="plan"><Markdown text={plan} {lang} /></div>
{:else if questions.length}
  {#each questions as question, index}
    <div class="question">
      {#if index || shown !== 'questions'}<p>{question.question}</p>{/if}
      {#each question.options ?? [] as option}
        <div>
          {option.label}{#if option.description}<span> · {option.description}</span>{/if}
        </div>
      {/each}
    </div>
  {/each}
{/if}
{#if fields.length}
  <dl class:mcp={review && item.name.startsWith('mcp__')}>
    {#each fields as [key, value]}
      <div class:alert={key === 'dangerouslyDisableSandbox' && value === true}>
        <dt>{label(key)}</dt>
        <dd>
          {#if Array.isArray(value) && key === 'allowedPrompts'}
            {#each value as rule}
              {#if rule?.tool && rule.prompt && Object.keys(rule).length === 2}
                <p><b>{rule.tool}</b> {rule.prompt}</p>
              {:else}
                <p>{formatValue(rule, lang)}</p>
              {/if}
            {/each}
          {:else}
            {formatValue(value, lang)}
          {/if}
        </dd>
      </div>
    {/each}
  </dl>
{/if}

<style>
  .workflow {
    font-size: 13px;
    color: var(--ink);
    overflow-wrap: anywhere;
    user-select: text;
  }
  .workflow strong {
    font-size: 14px;
    font-weight: var(--heading-weight);
  }
  .workflow p {
    margin: 3px 0;
    white-space: pre-wrap;
  }
  .workflow ol,
  .workflow li,
  .source,
  summary {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  .workflow ol {
    flex-wrap: wrap;
    list-style: none;
    margin: 6px 0;
    padding: 0;
    color: var(--muted);
  }
  .workflow :global(svg) {
    flex: none;
  }
  .source {
    align-items: flex-start;
    padding: 2px 3px 2px 5px;
    margin: 7px 0;
    background: color-mix(in srgb, var(--hover) 70%, transparent);
    border-radius: 8px;
  }
  details {
    flex: 1;
    min-width: 0;
  }
  summary {
    cursor: pointer;
    color: var(--muted);
    min-height: 26px;
    user-select: none;
  }
  summary:hover {
    color: var(--ink);
  }
  details[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  .source pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    tab-size: 2;
    max-height: min(34vh, 310px);
    overflow: auto;
    font: 12.5px/1.55 var(--mono);
    margin: 4px 0 8px 6px;
  }
  .path,
  .command {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
    min-width: 0;
    user-select: text;
  }
  .path code,
  .command pre {
    font: 12.5px/1.55 var(--mono);
    tab-size: 4;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    min-width: 0;
    margin: 0;
  }
  .path code {
    flex: 1;
  }
  .path :global(svg),
  .command :global(svg) {
    flex: none;
  }
  .command {
    background: color-mix(in srgb, var(--hover) 70%, transparent);
    padding: 4px 6px 4px 11px;
    border-radius: 9px;
    align-items: flex-start;
    gap: 9px;
    margin: 4px 0;
  }
  .command.review {
    background: var(--bg);
    padding: 8px 9px 8px 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    margin: 5px 0;
  }
  .command :global(> svg) {
    margin-top: 5px;
  }
  .command pre {
    flex: 1;
    color: var(--ink);
    padding: 3px 0;
    font-size: 13px;
  }
  .plan {
    margin: 7px 0 11px;
    color: var(--ink);
  }
  .plan :global(.prose) {
    font-size: 14px;
  }
  .question {
    padding: 4px 0 10px;
    color: var(--ink);
  }
  .question span {
    color: var(--muted);
  }
  .question p {
    font-weight: var(--heading-weight);
    margin-bottom: 4px;
  }
  dl {
    margin: 4px 0;
    line-height: 1.55;
    font-size: 13px;
    user-select: text;
  }
  dl > div {
    display: flex;
    align-items: baseline;
    gap: 12px;
    margin: 4px 0;
    overflow-wrap: anywhere;
  }
  dt {
    flex: none;
    min-width: 58px;
    max-width: 28%;
    color: var(--muted);
  }
  dd {
    margin: 0;
    white-space: pre-wrap;
    color: var(--ink);
    min-width: 0;
  }
  .mcp > div {
    display: grid;
    grid-template-columns: minmax(0, 32%) minmax(0, 1fr);
    border-top: 1px solid var(--line);
    padding-block: 6px;
    margin: 0;
  }
  .mcp dt {
    min-width: 0;
    max-width: none;
  }
  .alert,
  .alert dt,
  .alert dd {
    color: var(--red);
  }
</style>
