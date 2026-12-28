<script lang="ts">
  import { untrack } from 'svelte'
  import { t } from '../session.svelte'
  import Modal from '../Modal.svelte'
  import Segmented from '../Segmented.svelte'
  import Choice from './Choice.svelte'
  import {
    events,
    hasMatcher,
    exampleMatcher,
    hookKinds,
    kindLabels,
    editableKind,
    editorValues,
    handlerFor,
    type HookKind,
    type HookRow,
    type HookScope,
    type Rule,
    type EditorValues,
  } from './hookRules'

  let {
    row,
    initial,
    scopes,
    error,
    saving,
    cancel,
    submit,
  }: {
    row?: HookRow
    initial: HookScope
    scopes: readonly { value: HookScope; label: string }[]
    error: string
    saving: boolean
    cancel: () => void
    submit: (scope: HookScope, rule: Rule) => void
  } = $props()
  const existing = untrack(() => row)
  let scope = $state(untrack(() => initial))
  let event = $state(existing?.index.event || 'PreToolUse')
  let matcher = $state(existing?.matcher || '')
  let kind = $state<HookKind>(
    existing && editableKind(existing.action.type) ? existing.action.type : 'command',
  )
  const drafts = new Map<HookKind, EditorValues>()
  const matchers = new Map<string, string>()
  let fields = $state(editorValues(existing?.action ?? { type: 'command' }))
  let validation = $state('')
  const compatible = $derived(hookKinds(event))
  const eventOptions = $derived(Object.entries(events).map(([name, zh]) => [name, name, t(zh, '')]))
  const messages = $derived<Record<string, string>>({
    required: t('请填写执行内容。', 'Enter what the hook should run.'),
    timeout: t('超时秒数必须大于 0。', 'Timeout must be greater than zero.'),
    url: t('请填写有效的 HTTP 或 HTTPS 地址。', 'Enter an HTTP or HTTPS URL.'),
    json: t('其他参数需要是 JSON 对象。', 'Additional options must be a JSON object.'),
    options: t('请检查其他参数的值是否符合 Hook 格式。', 'Check the value types in additional options.'),
    duplicate: t('其他参数中不能重复填写已有字段。', 'Do not repeat fields already shown in the form.'),
    matcher: t('请检查匹配规则。', 'Check the matcher expression.'),
    kind: t('此事件不支持当前类型，请重新选择。', 'Choose a supported type for this event.'),
  })
  function changeKind(next: string) {
    if (!editableKind(next) || next === kind) return
    drafts.set(kind, $state.snapshot(fields))
    kind = next
    fields = drafts.get(kind) ?? editorValues({ type: kind })
    validation = ''
  }
  function changeEvent(next: string) {
    // Matchers on different events refer to different inputs (tool, filename, etc.).
    matchers.set(event, matcher)
    event = next
    matcher = matchers.get(next) ?? ''
    if (!hookKinds(next).includes(kind)) changeKind('command')
    validation = ''
  }
  function save() {
    if (saving) return
    const pattern = hasMatcher(event) ? matcher.trim() : ''
    if (!compatible.includes(kind)) {
      validation = 'kind'
      return
    }
    if (pattern && pattern !== '*' && event !== 'FileChanged') {
      try {
        new RegExp(pattern)
      } catch {
        validation = 'matcher'
        return
      }
    }
    try {
      const handler = handlerFor(kind, fields)
      validation = ''
      submit(scope, { event, matcher: pattern, handler })
    } catch (e) {
      validation = (e as Error).message
    }
  }
</script>

<Modal wide title={existing ? t('编辑 Hook', 'Edit hook') : t('新建 Hook', 'New hook')} {cancel}>
  <div class="fields" inert={saving}>
    {#if !existing && scopes.length > 1}
      <Segmented
        label={t('保存范围', 'Save to')}
        value={scope}
        options={scopes}
        onchange={(next) => (scope = next)}
      />
    {/if}
    <div class="pair">
      <div class="field">
        <span>{t('触发事件', 'Event')}</span>
        <Choice
          label={t('触发事件', 'Event')}
          value={event}
          options={eventOptions}
          choose={changeEvent}
        />
      </div>
      <div class="field">
        <span>{t('执行方式', 'Type')}</span>
        <Choice
          label={t('执行方式', 'Type')}
          value={kind}
          options={compatible.map((type) => [type, t(...kindLabels[type])])}
          choose={changeKind}
        />
      </div>
    </div>
    {#if hasMatcher(event)}
      <label>
        {event === 'FileChanged' ? t('监听文件名', 'Watched filenames') : t('匹配规则', 'Matcher')}
        <input
          bind:value={matcher}
          spellcheck="false"
          placeholder={(event === 'FileChanged'
            ? t('用 | 分隔，例如 ', 'Separate with |, e.g. ')
            : t('留空匹配全部，例如 ', 'Leave blank for all, e.g. ')) + exampleMatcher(event)}
        />
      </label>
    {/if}
    {#if kind === 'mcp_tool'}
      <div class="pair">
        <label>{t('服务器', 'Server')}<input bind:value={fields.value} spellcheck="false" /></label>
        <label>{t('工具', 'Tool')}<input bind:value={fields.tool} spellcheck="false" /></label>
      </div>
    {:else if kind === 'http'}
      <label>URL<input bind:value={fields.value} placeholder="https://" spellcheck="false" /></label>
    {:else}
      <label>
        {kind === 'command' ? t('命令', 'Command') : t('提示词', 'Prompt')}
        <textarea
          rows="3"
          spellcheck="false"
          bind:value={fields.value}
          placeholder={kind === 'command'
            ? t('输入要执行的命令', 'Enter a command')
            : t('可用 $ARGUMENTS 引用事件输入', 'Use $ARGUMENTS for the event input')}></textarea>
      </label>
    {/if}
    <div class="timeout">
      <label>
        {t('超时（秒）', 'Timeout (seconds)')}<input
          type="number"
          min="0"
          step="any"
          bind:value={fields.timeout}
          placeholder={t('默认', 'Default')}
        />
      </label>
    </div>
    <details>
      <summary>{t('其他参数', 'Additional options')} · JSON</summary>
      <textarea
        aria-label={t('其他参数', 'Additional options')}
        rows="4"
        spellcheck="false"
        bind:value={fields.extra}
        placeholder={kind === 'http'
          ? '{"headers": {}}'
          : kind === 'command'
            ? '{"async": false}'
            : kind === 'mcp_tool'
              ? '{"input": {}}'
              : '{"model": "sonnet"}'}></textarea>
    </details>
    <span class="settings-note">
      {scopes.find((s) => s.value === scope)?.label} · {scope === 'project'
        ? t(
            '写入项目共享设置，请确认团队可以信任此操作。',
            'Shared with this project. Only save actions your team trusts.',
          )
        : t('触发时自动运行，请只保存可信的操作。', 'Runs automatically. Save only actions you trust.')}
    </span>
  </div>
  {#if error || validation || !compatible.includes(kind)}
    <div class="settings-error" role="alert">{messages[validation] || error || messages.kind}</div>
  {/if}
  {#snippet actions()}
    <button class="secondary" disabled={saving} onclick={cancel}>{t('取消', 'Cancel')}</button>
    <button class="primary" disabled={saving || !compatible.includes(kind)} onclick={save}>
      {saving ? t('保存中…', 'Saving…') : t('保存', 'Save')}
    </button>
  {/snippet}
</Modal>

<style>
  .fields,
  .field,
  label {
    display: grid;
    gap: 6px;
    min-width: 0;
    font: var(--ui-font);
  }
  .fields {
    gap: 13px;
    padding: 9px 2px 3px;
  }
  .pair {
    display: grid;
    grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
    gap: 14px;
  }
  input,
  textarea,
  .field :global(.choice) {
    padding: 7px 10px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 9px;
    font: inherit;
    min-width: 0;
    width: 100%;
    user-select: text;
  }
  .field :global(.choice) {
    justify-content: space-between;
    height: 35px;
  }
  .field :global(.choice:hover) {
    background: var(--hover);
  }
  .timeout label {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .timeout input {
    width: 104px;
  }
  textarea {
    resize: vertical;
    min-height: 62px;
    line-height: 1.5;
  }
  details {
    color: var(--muted);
  }
  summary {
    cursor: pointer;
  }
  details textarea {
    margin-top: 8px;
    font-family: var(--mono);
    color: var(--ink);
  }
</style>
