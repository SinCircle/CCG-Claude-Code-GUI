<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { ArrowUp, MessageCircleQuestion, RotateCcw } from 'lucide-svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import Markdown from './fold/Markdown.svelte'
  import Copy from './fold/Copy.svelte'
  import Mark from './Mark.svelte'
  import ToolIcon from './fold/ToolIcon.svelte'
  let input: HTMLTextAreaElement, log: HTMLElement
  onMount(() => {
    if (app.side === 'question' && !document.activeElement?.matches('[role=tab]:focus-visible'))
      input.focus({ preventScroll: true })
  })
  $effect(() => {
    void app.sideHistory.length
    void app.sidePending
    void tick().then(() => {
      if (log) log.scrollTop = log.scrollHeight
    })
  })
  function ask() {
    if (!app.sidePending && app.sideDraft.trim()) app.askSide()
    input.focus()
  }
</script>

<div class="side-chat">
  <div class="log" bind:this={log} aria-live="polite">
    {#if !app.sideHistory.length && !app.sidePending}
      <div class="blank">
        <MessageCircleQuestion size={27} />
        <strong>{t('顺便问一句', 'Ask a side question')}</strong>
        <p>
          {t(
            'Claude 可以参考主对话。这里的问答只留在侧聊中。',
            'Claude can refer to the main conversation. These exchanges stay in the side chat.',
          )}
        </p>
      </div>
    {/if}
    {#each app.sideHistory as item}
      <div class="question">{item.question}</div>
      <div class="answer">
        <Markdown text={item.response} lang={app.lang} /><span class="copy">
          <Copy text={item.response} lang={app.lang} />
        </span>
      </div>
    {/each}
    {#if app.sidePending}
      <div class="question">{app.sidePending}</div>
      <div class="running">
        <span class="status-icon">
          {#if app.sideRetry}<ToolIcon name="Retry" active />{:else}<Mark size={17} active />{/if}
        </span>
        <span class="ellipsis">
          {app.sideRetry || t('正在思考…', 'Thinking…')}
        </span>
      </div>
    {/if}
  </div>
  {#if app.sideError}<p class="error">{app.sideError}</p>{/if}
  <div class="entry">
    <textarea
      rows="1"
      bind:this={input}
      bind:value={app.sideDraft}
      placeholder={t('在侧聊中提问', 'Ask in side chat')}
      onkeydown={(e) => {
        if (e.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          ask()
        }
      }}></textarea>
    <div class="row">
      <span>/btw</span>
      <div class="spacer"></div>
      {#if app.sideHistory.length}<button
          class="icon"
          disabled={!!app.sidePending}
          title={t('清空侧聊', 'Clear side chat')}
          onclick={() => app.clearQuestions()}
        >
          <RotateCcw size={15} />
        </button>{/if}
      <button
        class="post"
        aria-label={t('发送侧问', 'Send side question')}
        disabled={!!app.sidePending || !app.sideDraft.trim()}
        onclick={ask}
      >
        <ArrowUp size={17} />
      </button>
    </div>
  </div>
</div>

<style>
  .side-chat,
  .log {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }
  .log {
    padding: 13px 18px;
    overflow: auto;
    overscroll-behavior: contain;
  }
  .blank {
    margin: auto;
    display: grid;
    place-items: center;
    gap: 8px;
    max-width: 226px;
    text-align: center;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.65;
  }
  .blank strong {
    font-weight: 500;
    color: var(--ink);
    font-size: 15px;
  }
  .question {
    align-self: flex-end;
    padding: 8px 14px;
    border-radius: 18px;
    background: var(--hover);
    overflow-wrap: anywhere;
    max-width: 90%;
    white-space: pre-wrap;
    margin: 6px 0 22px;
  }
  .answer:hover .copy,
  .copy:has(:global(:focus-visible)) {
    opacity: 1;
    pointer-events: auto;
  }
  .copy {
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.13s;
    padding-right: 3px;
    position: absolute;
    left: -29px;
    top: -2px;
  }
  .answer {
    position: relative;
    margin-left: 12px;
    margin-bottom: 18px;
  }
  .status-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 17px;
    height: 17px;
  }
  .running {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    font-size: 13px;
  }
  .entry {
    margin: 10px 14px clamp(9px, 2vh, 21px);
    padding: 11px 10px 8px 14px;
    border: 1px solid var(--line);
    border-radius: 19px;
    background: var(--panel);
    box-shadow: var(--shadow);
  }
  textarea {
    field-sizing: content;
    resize: none;
    width: 100%;
    font: var(--body);
    min-height: 42px;
    max-height: 24vh;
  }
  .row {
    font: 12px var(--mono);
    color: var(--muted);
  }
  .post {
    color: var(--bg);
    background: var(--ink);
    width: 28px;
    height: 28px;
    border-radius: 50%;
  }
  .error {
    padding: 6px 18px;
    color: var(--red);
    font-size: 13px;
  }
</style>
