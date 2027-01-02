<script lang="ts">
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import { basename } from './claude'
  import { interruptKey, mainShortcut, plainEscape } from './composer-keys'
  import { dockSwap } from './motion'
  import { approvalTimers } from './approvalTimers'
  import { approvalTimeout } from './appPreferences.svelte'
  import { clock } from './visibleClock'
  import {
    ShieldCheck,
    MessageCircleQuestion,
    Check,
    Terminal,
    FilePenLine,
    ListChecks,
    Workflow,
  } from 'lucide-svelte'
  import ToolInput from './fold/ToolInput.svelte'
  import { printable, type Action } from './fold/feed'
  import { toolName, writeTool } from './fold/detail'

  let { req }: { req: any } = $props()
  const subtask = $derived(app.subtasks.get(req.ccgSubtask))
  const r = $derived(req.request)
  const name: string = $derived(r.tool_name)
  const input = $derived(r.input ?? {})
  const tool = $derived<Action>({ name, input, depth: 0, role: 'tool' })
  const mcp = $derived(name.startsWith('mcp__'))
  const shell = $derived(name === 'Bash' || name === 'PowerShell')
  const plan = $derived(name === 'ExitPlanMode')
  const workflow = $derived(name === 'Workflow')
  const questions: any[] = $derived(
    name === 'AskUserQuestion' && Array.isArray(input.questions) ? input.questions : [],
  )
  const title = $derived.by(() => {
    if (questions.length) return t('Claude 想问你', 'Claude has a question')
    if (plan) return t('确认执行计划', 'Review the implementation plan')
    if (workflow) return t('允许运行此工作流？', 'Run this workflow?')
    if (mcp) return t('允许调用此 MCP 工具？', 'Allow this MCP tool?')
    if (shell) return t('允许运行这条命令？', 'Run this command?')
    if (name === 'Write') return t('允许写入文件？', 'Write this file?')
    if (writeTool(name)) return t('允许编辑文件？', 'Edit this file?')
    if (name === 'Read') return t('允许读取文件？', 'Read this file?')
    if (name === 'WebFetch') return t('允许访问此网址？', 'Visit this URL?')
    return t('允许调用此工具？', 'Allow this tool?')
  })
  const explanation = $derived.by(() => {
    const path = printable(input.file_path ?? input.notebook_path)
    const displayed = new Set([path, basename(path), input.command, input.description])
    if (workflow) {
      displayed.add(input.script)
      displayed.add(input.scriptPath)
    }
    return [...new Set([r.description, r.decision_reason].map(printable))].filter(
      (value) => value && !displayed.has(value),
    )
  })
  const rules = $derived.by(() => {
    if (!Array.isArray(r.permission_suggestions) || questions.length || plan) return []
    return r.permission_suggestions
      .filter((s: any) => s.type === 'addRules' && s.destination === 'session' && s.behavior === 'allow')
      .flatMap((s: any) => (Array.isArray(s.rules) ? s.rules : []))
      .map((s: any) => (s?.toolName ? s.toolName + '(' + (s.ruleContent || '*') + ')' : printable(s)))
  })
  let selected = $state<string[][]>([])
  let custom = $state<string[]>([])
  let feedback = $state('')
  const sending = $derived(approvalTimers.sending.has(req))
  const decline = $derived(questions.length ? t('跳过', 'Skip') : t('拒绝', 'Deny'))
  const deadline = $derived(approvalTimers.deadlines.get(req))
  const remaining = $derived(
    deadline ? Math.min(approvalTimeout.value, Math.max(1, Math.ceil((deadline - $clock) / 1000))) : 0,
  )

  // Listen on the entire request, including tool previews and nested fields.
  // Capture before a button or editor can consume the event. Passive hover
  // and focus changes elsewhere in the app do not answer the prompt.
  function interaction(node: HTMLElement) {
    const controller = new AbortController()
    function cancel() {
      approvalTimers.interact(req)
      controller.abort()
    }
    for (const type of [
      'pointerdown',
      'click',
      'wheel',
      'keydown',
      'focusin',
      'input',
      'compositionstart',
      'paste',
    ]) {
      node.addEventListener(type, cancel, { capture: true, passive: true, signal: controller.signal })
    }
    return { destroy: () => controller.abort() }
  }

  const answers = $derived(
    Object.fromEntries(
      questions.map((q, i) => [
        q.question,
        [...(selected[i] || []), custom[i]?.trim()].filter(Boolean).join(', '),
      ]),
    ),
  )
  function toggle(i: number, label: string) {
    const list = selected[i] || []
    const multi = questions[i].multiSelect
    if (!multi) custom[i] = ''
    selected[i] = list.includes(label)
      ? list.filter((s) => s !== label)
      : multi
        ? [...list, label]
        : [label]
  }
  async function decide(yes: boolean, session = false) {
    if (sending || req !== app.approvals[0]) return
    await app.reply(req, yes, questions.length ? answers : undefined, feedback.trim(), session)
  }
  function shortcut(e: KeyboardEvent) {
    if (sending || req !== app.approvals[0] || app.panel || app.sideExpanded || app.view !== 'chat')
      return
    if (plainEscape(e) && mainShortcut(e)) {
      e.preventDefault()
      void decide(false)
    } else if ((subtask || (app.busy && !app.stopping)) && interruptKey(e) && mainShortcut(e)) {
      e.preventDefault()
      if (subtask) subtask.stop()
      else void app.interrupt()
    }
  }
</script>

<svelte:window onkeydown={shortcut} />
<section aria-label={title} use:interaction transition:dockSwap|global>
  <div class="heading">
    {#if questions.length}<MessageCircleQuestion size={18} />
    {:else if shell}<Terminal size={18} />
    {:else if plan}<ListChecks size={18} />
    {:else if workflow}<Workflow size={18} />
    {:else if writeTool(name)}<FilePenLine size={17} />
    {:else}<ShieldCheck size={18} />{/if}
    <span>{title}</span>
    {#if app.approvals.length > 1}<small>1 / {app.approvals.length}</small>{/if}
    {#if !questions.length && !workflow && !mcp}<code>{name}</code>{/if}
  </div>
  <div class="body">
    {#if subtask}
      <button class="origin ellipsis" onclick={() => app.openAgent(subtask.id)}>
        {t('子代理', 'Subagent')} · {subtask.row.title}
      </button>
    {/if}
    {#each questions as q, i}
      <div class="question">
        <div class="prompt">
          {#if questions.length > 1}<span class="index">{i + 1}.</span>{/if}
          <span>{q.question}</span>
          {#if q.multiSelect}<small>{t('可多选', 'Select multiple')}</small>{/if}
        </div>
        {#each q.options || [] as o}
          {@const active = !!selected[i]?.includes(o.label)}
          <button
            class="option"
            class:chosen={active}
            aria-pressed={active}
            onclick={() => toggle(i, o.label)}
          >
            <span class="selector" class:multi={q.multiSelect}>
              {#if active}<Check size={12} strokeWidth={2.5} />{/if}
            </span>
            <span class="label">{o.label}</span>
            {#if o.description}<span class="description">{o.description}</span>{/if}
          </button>
          {#if active && o.preview}<pre>{o.preview}</pre>{/if}
        {/each}
        <input
          class="custom"
          aria-label={t('其他回答', 'Other answer')}
          placeholder={t('其他回答…', 'Other answer…')}
          bind:value={custom[i]}
          oninput={() => {
            if (!q.multiSelect) selected[i] = []
          }}
        />
      </div>
    {:else}
      {#if mcp}<div class="tool-id" title={name}>{toolName(name, app.lang)}</div>{/if}
      {#each explanation as text}<p class="hint">{text}</p>{/each}
      {#if r.blocked_path && r.blocked_path !== input.file_path}
        <p class="blocked">{t('受限路径', 'Restricted path')} · {r.blocked_path}</p>
      {/if}
      <ToolInput item={tool} lang={app.lang} review />
      {#if workflow}
        <p class="hint">
          {t(
            '工作流可在后台启动多个子代理，可能消耗较多额度。',
            'This workflow can start multiple subagents in the background and use a large number of tokens.',
          )}
        </p>
      {/if}
    {/each}
  </div>
  {#if rules.length}
    <p class="rule" id="session-permission-scope">
      {t('若选择本会话允许，授权范围为', 'Session permission would cover')}
      <code>{rules.join(' · ')}</code>
    </p>
  {/if}
  <div class="actions">
    {#if !questions.length}
      <input
        class="reason"
        aria-label={t('拒绝原因', 'Reason for declining')}
        placeholder={t('拒绝原因（可选）', 'Reason (optional)')}
        bind:value={feedback}
      />
    {:else}<span class="spacer"></span>{/if}
    <button
      disabled={sending}
      class="decline"
      aria-keyshortcuts="Escape"
      aria-label={decline}
      title={decline + ' · Esc'}
      data-width={approvalTimeout.value ? decline + '\u2002' + approvalTimeout.value + 's' : undefined}
      onclick={() => decide(false)}
    >
      <span>
        {decline}{#if remaining}{'\u2002'}<span role="timer">{remaining}s</span>{/if}
      </span>
    </button>
    {#if rules.length}
      <button
        disabled={sending}
        class="secondary"
        aria-describedby="session-permission-scope"
        onclick={() => decide(true, true)}
      >
        {t('本会话允许', 'Allow for session')}
      </button>
    {/if}
    <button
      class="primary"
      disabled={sending || questions.some((q) => !answers[q.question])}
      onclick={() => decide(true)}
    >
      {questions.length ? t('提交', 'Submit') : t('允许一次', 'Allow once')}
    </button>
  </div>
</section>

<style>
  .origin {
    display: block;
    max-width: 100%;
    color: var(--muted);
    font: var(--fold-font);
    margin-bottom: 8px;
  }
  .origin:hover {
    color: var(--ink);
  }
  section {
    display: flex;
    flex-direction: column;
    min-width: 0;
    max-height: min(62vh, 600px);
    padding: 16px 18px 13px;
    border: 1px solid var(--line);
    border-radius: 20px;
    background: var(--panel);
    box-shadow: var(--shadow);
  }
  .heading,
  .actions,
  .prompt {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .heading {
    font-weight: 600;
    font-size: 15px;
    margin-bottom: 7px;
    flex: none;
  }
  .heading :global(svg) {
    color: var(--accent-text);
  }
  .heading code {
    margin-left: auto;
    max-width: 50%;
    overflow-wrap: anywhere;
    font: 12px var(--mono);
    color: var(--muted);
  }
  .body {
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 0 2px 5px;
    overflow-wrap: anywhere;
    font-size: 14px;
    user-select: text;
  }
  .tool-id {
    font: var(--ui-font);
    font-weight: 500;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .hint,
  .blocked,
  .rule {
    font-size: 13px;
    line-height: 1.55;
    white-space: pre-wrap;
    margin: 4px 0 6px;
    color: var(--muted);
  }
  .blocked {
    color: var(--accent-text);
  }
  .rule {
    flex: none;
    margin: 4px 2px 0;
    max-height: 6lh;
    overflow: auto;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .rule code {
    color: var(--ink);
    font: 12px var(--mono);
  }
  .question + .question {
    margin-top: 15px;
  }
  .prompt {
    margin: 2px 0 8px;
    white-space: pre-wrap;
    align-items: baseline;
    font-size: 15px;
  }
  .index,
  small {
    color: var(--muted);
    font-size: 12px;
    font-weight: 400;
    white-space: nowrap;
  }
  input {
    color: var(--ink);
    font-size: 13px;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 9px;
    min-width: 0;
  }
  input:focus {
    border-color: var(--accent);
  }
  .custom {
    margin: 7px 0 2px;
    width: 100%;
  }
  .option {
    display: flex;
    width: 100%;
    justify-content: start;
    text-align: left;
    white-space: normal;
    padding: 8px 9px;
    gap: 10px;
    overflow-wrap: anywhere;
    line-height: 1.5;
    margin-top: 2px;
  }
  .option:focus-visible {
    outline-offset: -2px;
  }
  .label {
    font-weight: 500;
    min-width: 0;
    max-width: 44%;
  }
  .label:last-child {
    max-width: 100%;
  }
  .description {
    color: var(--muted);
    font-size: 13px;
    flex: 1;
    min-width: 0;
  }
  .selector {
    display: grid;
    place-items: center;
    flex: none;
    border: 1px solid var(--subtle);
    width: 16px;
    height: 16px;
    border-radius: 50%;
  }
  .multi {
    border-radius: 4px;
  }
  .chosen {
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }
  .chosen .selector {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--panel);
  }
  pre {
    white-space: pre-wrap;
    margin: 0 0 7px;
    padding: 8px;
    border-radius: 8px;
    background: var(--bg);
    font: 12px/1.5 var(--mono);
  }
  .actions {
    font-size: 13px;
    flex: none;
    margin-top: 6px;
  }
  .reason {
    flex: 1;
    border-color: transparent;
    padding-left: 3px;
  }
  .reason:focus {
    padding-left: 8px;
  }
  .decline {
    display: inline-grid;
    padding: 8px 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* The first pointer press cancels the clock. Keep the target in place
     until release, even when pressing the seconds at its left/right edge. */
  .decline > span,
  .decline::after {
    grid-area: 1 / 1;
  }
  .decline::after {
    content: attr(data-width);
    visibility: hidden;
  }
  .decline:hover {
    color: var(--red);
  }
  @media (max-height: 600px) {
    section {
      padding: 12px 14px 10px;
      max-height: 53vh;
    }
    section:has(.rule, .tool-id) {
      max-height: 64vh;
    }
    .heading {
      margin-bottom: 4px;
    }
    .body {
      padding-bottom: 0;
    }
    .rule {
      max-height: 3lh;
    }
    .option {
      padding-block: 6px;
    }
    .actions {
      margin-top: 5px;
    }
  }
  @media (max-width: 620px) {
    .heading code {
      max-height: 43px;
      overflow: auto;
      max-width: 38%;
    }
    .actions {
      gap: 5px;
      flex-wrap: wrap;
    }
    .actions button {
      padding: 7px 9px;
    }
    .reason {
      min-width: 88px;
    }
  }
</style>
