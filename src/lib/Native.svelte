<script module lang="ts">
  import { listen } from '@tauri-apps/api/event'
  // One listener pair for this window. Late terminal events during teardown have no receiver.
  let output: ((data: string) => void) | undefined
  let exit: (() => void) | undefined
  const subscribed = Promise.all([
    listen<string>('native-output', ({ payload }) => output?.(payload)),
    listen('native-exit', () => exit?.()),
  ])
</script>

<script lang="ts">
  import { onMount } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { Terminal } from '@xterm/xterm'
  import { FitAddon } from '@xterm/addon-fit'
  import '@xterm/xterm/css/xterm.css'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  let target: HTMLElement
  let exited = $state(false)
  onMount(() => {
    const term = new Terminal({
      fontSize: 14,
      fontFamily: "'Cascadia Mono',Consolas,monospace",
      cursorBlink: true,
      minimumContrastRatio: 4.5,
      scrollback: 8000,
      theme: { background: '#201f1d', foreground: '#f7f4ec', cursor: '#db805e' },
      allowProposedApi: false,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(target)
    fit.fit()

    let disposed = false
    const obs = new ResizeObserver(() => {
      if (!disposed) fit.fit()
    })
    const start = async () => {
      await subscribed
      if (disposed) return
      output = (data) => term.write(Uint8Array.from(atob(data), (x) => x.charCodeAt(0)))
      exit = () => (exited = true)
      term.onData((data) => {
        if (!exited) invoke('native_write', { data }).catch(app.fail)
      })
      term.onResize(({ rows, cols }) => void invoke('native_resize', { rows, cols }))
      await invoke('native_start', {
        cwd: app.cwd,
        id: app.nativeId,
        promptKeys: app.promptKeys,
        resume: !!app.id,
        cols: term.cols,
        rows: term.rows,
      })
      if (disposed) return
      obs.observe(target)
      term.focus()
    }
    start().catch((e) => {
      app.fail(e)
      exited = true
    })
    return () => {
      disposed = true
      obs.disconnect()
      output = undefined
      exit = undefined
      term.dispose()
    }
  })
</script>

<div class="terminal">
  <div class="x" bind:this={target}></div>
  {#if exited}<button class="primary" onclick={() => app.leaveNative()}>
      {t('已退出 · 返回会话', 'Exited · Back to chat')}
    </button>{/if}
</div>

<style>
  .terminal {
    position: relative;
    flex: 1;
    min-height: 0;
    padding: 12px;
    background: #201f1d;
  }
  .x {
    height: 100%;
    overflow: hidden;
    color: #f7f4ec;
    font-family: var(--mono);
  }
  .terminal button {
    position: absolute;
    bottom: 20px;
    left: 50%;
    transform: translateX(-50%);
  }
</style>
