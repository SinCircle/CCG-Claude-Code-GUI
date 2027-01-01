<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { quadOut } from 'svelte/easing'
  import { surface } from './motion'
  import { ArrowUp, MessageCircleQuestion, RotateCcw } from 'lucide-svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import Markdown from './fold/Markdown.svelte'
  import Copy from './fold/Copy.svelte'
  import FailureNotice from './fold/FailureNotice.svelte'
  import ReplyStatus from './ReplyStatus.svelte'
  import { replyState } from './replyState.svelte'
  import References from './References.svelte'
  import { mentions } from './mentions'
  import { fileInput } from './fileInput'
  import { quotePaste } from './quotePaste'
  let input: HTMLTextAreaElement, log: HTMLElement
  let mirror = $state<HTMLElement>()
  const draft = $derived(mentions(app.sideDraft))
  function updateDraft(patch: { text: string; caret: number }) {
    app.sideDraft = patch.text
    if (input.value !== draft.value) {
      input.value = draft.value
      input.setSelectionRange(patch.caret, patch.caret)
    }
  }
  function insertReference(text: string) {
    const start = input.selectionStart,
      end = input.selectionEnd
    const prefix = start && !/\s/.test(input.value[start - 1]) ? ' ' : ''
    const suffix = /\s/.test(input.value[end] || '') ? '' : ' '
    updateDraft(draft.replace(start, end, prefix + text + suffix))
  }
  const initialTail = untrack(() => app.sideHistory.at(-1))
  // A pending exchange becomes the last history entry in place. Reuse its
  // question even if the same text is submitted twice.
  const exchanges = $derived(
    app.sidePending || app.sideFailed
      ? [...app.sideHistory, { question: app.sidePending || app.sideFailed, response: '' }]
      : app.sideHistory,
  )
  function arrive(_node: HTMLElement, incoming: boolean) {
    if (
      !incoming ||
      document.hidden ||
      matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches
    )
      return { duration: 0 }
    return {
      duration: 220,
      easing: quadOut,
      css: (t: number, u: number) => `opacity:${t};translate:0 ${3 * u}px;filter:blur(${1.5 * u}px)`,
    }
  }
  onMount(() => {
    if (app.side === 'question' && !document.activeElement?.matches('[role=tab]:focus-visible'))
      input.focus({ preventScroll: true })
  })
  let follow = true
  function bottom() {
    if (follow && log && app.side === 'question') log.scrollTop = log.scrollHeight
  }
  function scrolled() {
    if (log.clientHeight && app.side === 'question')
      follow = log.scrollHeight - log.clientHeight - log.scrollTop <= 8
  }
  // side_question returns one complete response. Only the visible prefix
  // changes here. Copy and the next side question still use the full reply.
  let seen = initialTail
  let revealing = $state.raw<typeof initialTail>()
  let prefix = $state('')
  $effect.pre(() => {
    const tail = exchanges.at(-1)
    const fresh = tail !== seen
    seen = tail
    revealing = undefined
    if (app.side !== 'question' || !fresh || !tail?.response) return
    const reduce = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
    if (reduce.matches || document.hidden) return
    const text = tail.response
    const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)
    const start = performance.now()
    const groups = [3, 6, 4, 8, 5, 7, 4]
    let index = 0
    let end = 0
    let timer: number
    function advance() {
      const elapsed = performance.now() - start
      const size = Math.ceil(groups[index++ % groups.length] * Math.max(1, text.length / 310))
      const part = segments.containing(end + size - 1)
      if (!part || elapsed >= 2800 || document.hidden || reduce.matches) {
        revealing = undefined
      } else {
        end = part.index + part.segment.length
        prefix = text.slice(0, end)
        revealing = tail
        timer = window.setTimeout(advance, 42)
      }
      void tick().then(bottom)
    }
    advance()
    return () => clearTimeout(timer)
  })
  let shown: (typeof exchanges)[number] | undefined
  $effect(() => {
    if (app.side !== 'question') return
    // A tab switch alone should preserve the reader's position.
    const tail = exchanges.at(-1)
    if (tail === shown) return
    if (!shown || !tail?.response) follow = true
    shown = tail
    void tick().then(bottom)
  })
  function ask() {
    if (!app.sidePending && app.sideDraft.trim()) app.askSide()
    input.focus()
  }
</script>

<div class="side-chat">
  <div class="log" bind:this={log} aria-live="polite" aria-busy={!!revealing} onscroll={scrolled}>
    {#if !exchanges.length}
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
    {#each exchanges as item, i}
      {@const incoming = i === exchanges.length - 1 && item !== initialTail && app.side === 'question'}
      {@const reporting = item === revealing}
      <div class="question"><References parts={mentions(item.question, true).parts} /></div>
      <div class="reply">
        {#if item.response}
          <div class="answer" in:arrive={incoming}>
            <Markdown
              text={reporting ? prefix : item.response}
              lang={app.lang}
              cwd={app.cwd}
              streaming={reporting}
            />
            <span class="copy"><Copy text={item.response} lang={app.lang} /></span>
          </div>
        {/if}
        {#if !item.response && app.sideFailed}
          <FailureNotice
            text={app.sideError}
            lang={app.lang}
            onretry={() => app.retrySide()}
            disabled={app.status === 'starting'}
          />
        {:else if !item.response || reporting}
          <div
            class="running status-line"
            class:reporting
            role="status"
            transition:surface|global={'hint'}
          >
            <ReplyStatus state={replyState(reporting ? 'reporting' : 'requesting', app.sideRetry)} />
          </div>
        {/if}
      </div>
    {/each}
  </div>
  {#if app.sideError && !app.sideFailed}<p class="error">{app.sideError}</p>{/if}
  <div class="entry">
    <div class="editor">
      {#if draft.files.length}
        <div bind:this={mirror} class="mirror" aria-hidden="true">
          <References parts={draft.parts} editor />
        </div>
      {/if}
      <textarea
        rows="1"
        bind:this={input}
        use:fileInput={{
          insert: insertReference,
          failed: () => app.fail(t('无法粘贴文件，请重试。', 'Could not paste files. Try again.')),
        }}
        use:quotePaste={insertReference}
        value={draft.value}
        oninput={(e) =>
          updateDraft(
            draft.edit(
              input.value,
              input.selectionStart,
              e instanceof InputEvent && e.inputType === 'deleteContentForward',
            ),
          )}
        onscroll={() => {
          if (mirror) mirror.scrollTop = input.scrollTop
        }}
        placeholder={t('在侧聊中提问', 'Ask in side chat')}
        onkeydown={(e) => {
          if (e.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            ask()
          }
        }}></textarea>
    </div>
    <div class="row">
      <span>/btw</span>
      <div class="spacer"></div>
      {#if app.sideHistory.length || app.sideFailed}<button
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
    overflow-anchor: none;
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
  /* The outgoing status shares the answer's row during the handoff. */
  .reply {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
    flex: none;
  }
  .running,
  .answer {
    grid-area: 1 / 1;
    min-width: 0;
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
  .answer,
  .reply > :global(.notice.error) {
    position: relative;
    margin-left: 12px;
    margin-bottom: 18px;
  }
  /* Use the last answer's trailing space so the text stays pinned on exit. */
  .reply:last-child .answer {
    margin-bottom: 30px;
  }
  .running.reporting {
    align-self: end;
  }
  .entry {
    margin: 10px 14px clamp(9px, 2vh, 21px);
    padding: 11px 10px 8px 14px;
    border: 1px solid var(--line);
    border-radius: 19px;
    background: var(--panel);
    box-shadow: var(--shadow);
  }
  .entry:global([data-file-drop]) {
    outline: 2px dashed var(--accent);
  }
  .editor,
  textarea {
    position: relative;
  }
  .mirror {
    position: absolute;
    inset: 0;
    pointer-events: none;
    white-space: pre-wrap;
    overflow-wrap: break-word;
    color: transparent;
    overflow: hidden;
  }
  textarea,
  .mirror {
    display: block;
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
