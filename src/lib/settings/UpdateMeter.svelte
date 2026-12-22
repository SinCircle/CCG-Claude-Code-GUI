<script lang="ts">
  import { t } from '../session.svelte'
  import type { UpdateProgress } from '../updateProgress'

  let {
    progress,
    fallback,
  }: {
    progress?: UpdateProgress
    fallback: UpdateProgress['stage'] | 'restarting'
  } = $props()

  const stage = $derived(progress?.stage ?? fallback)
  const percent = $derived.by(() => {
    if (!progress) return
    const { received, total, percent } = progress
    const value = total && total > 0 && received != null ? (100 * received) / total : percent
    if (value != null && value >= 0 && value <= 100) return Math.floor(value)
  })
  const label = $derived(
    {
      checking: t('检查中', 'Checking'),
      downloading: percent == null ? t('下载中', 'Downloading') : t('下载', 'Download'),
      verifying: t('校验中', 'Verifying'),
      installing: t('安装中', 'Installing'),
      updating: t('更新中', 'Updating'),
      restarting: t('重启中', 'Restarting'),
    }[stage],
  )
  const bytes = $derived(
    progress?.total && progress.received != null
      ? (progress.received / 1e6).toFixed(1) + ' / ' + (progress.total / 1e6).toFixed(1) + ' MB'
      : undefined,
  )
</script>

<span
  role="progressbar"
  aria-label={label}
  aria-valuenow={percent}
  title={bytes}
  class:pending={percent == null}
  style:--fraction={(percent ?? 0) / 100}
>
  {percent == null ? label : label + ' ' + percent + '%'}
</span>

<style>
  span {
    position: relative;
    width: 100%;
    white-space: nowrap;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    text-align: center;
    padding-bottom: 2px;
    line-height: 18px;
    overflow: clip;
  }
  @container settings (max-width: 325px) {
    span {
      font-size: 11px;
    }
  }
  span::before,
  span::after {
    content: '';
    position: absolute;
    inset: auto 0 0;
    height: 2px;
    border-radius: 2px;
    background: currentColor;
    opacity: 0.12;
  }
  span::after {
    transform-origin: left;
    transform: scaleX(var(--fraction));
    transition: transform 120ms linear;
    opacity: 0.76;
  }
  .pending::after {
    width: 38%;
    transform: none;
    animation: scan 1s ease-in-out infinite alternate;
  }
  @keyframes scan {
    to {
      transform: translateX(163%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .pending::after {
      animation: none;
      width: 100%;
      opacity: 0.32;
    }
    span::after {
      transition: none;
    }
  }
</style>
