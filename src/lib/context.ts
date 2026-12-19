export type ContextUsage = {
  used: number | null
  max: number | null
  ratio: number | null
  percent: number | null
  left: number | null
  model: string
  estimated: boolean
}

const tokens = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null)
const modelId = (v: unknown) => (typeof v === 'string' && v !== '<synthetic>' ? v : '')
const largeWindow = /\[1m\]$/i

// Claude's live context counter covers the latest API input, including both
// cache reads and writes. Output, billing totals and subagent spend are separate.
function inputTokens(usage: any): number | null {
  const input = tokens(usage?.input_tokens)
  const write = tokens(usage?.cache_creation_input_tokens)
  const read = tokens(usage?.cache_read_input_tokens)
  const sum = (input ?? 0) + (write ?? 0) + (read ?? 0)
  return sum > 0 ? tokens(sum) : null
}

function latest(events: readonly any[]) {
  let compacted = false
  let summarySeen = false
  let post: number | null = null
  let delta: number | null = null
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (!e || e.parent_tool_use_id || e.isSidechain || e.error) continue
    if (e.type === 'user' && e.isCompactSummary) {
      summarySeen = true
      continue
    }
    if (e.type === 'system' && e.subtype === 'compact_boundary') {
      if (compacted) break
      compacted = true
      post = tokens(e.compact_metadata?.post_tokens ?? e.compactMetadata?.postTokens)
      continue
    }
    if (e.type === 'stream_event' && e.event?.type === 'message_delta') {
      delta ??= inputTokens(e.event.usage)
      continue
    }
    const msg =
      e.type === 'assistant'
        ? e.message
        : e.type === 'stream_event' && e.event?.type === 'message_start'
          ? e.event.message
          : null
    if (!msg || msg.model === '<synthetic>') continue
    const used = delta ?? inputTokens(msg.usage)
    // Some older/partial transcripts retain only the summary marker.
    compacted ||= summarySeen
    if (used === null && !compacted) continue
    const model = modelId(e.requestedModel) || modelId(msg.model)
    return {
      model,
      actual: modelId(msg.model),
      used: compacted ? post : used,
      compacted,
      hint: tokens(e.estimatedContextWindow),
    }
  }
  return { model: '', actual: '', used: post, compacted: compacted || summarySeen, hint: null }
}

// summary is get_context_usage(detail: 'summary') or an explicit /context.
// Prefer the active window to the model's hard limit when auto-compact is on.
export function contextUsage(
  events: readonly any[],
  result?: any,
  summary?: any,
  activeModel = '',
): ContextUsage {
  const last = latest(events)
  const models = result?.modelUsage
  // The CLI strips [1m] for the API but keeps it in settings and modelUsage.
  const tagged = last.model + '[1m]'
  const model =
    modelId(activeModel) ||
    modelId(summary?.model) ||
    (!models?.[last.model] && models?.[tagged] ? tagged : last.model)
  const same =
    model === last.model || model === last.actual || model.replace(largeWindow, '') === last.actual
  const current = !summary?.model || summary.model === model ? summary : null
  const measured = same ? last.used : null
  const api = last.compacted ? null : inputTokens(current?.apiUsage)
  const used = measured ?? api ?? tokens(current?.totalTokens) ?? last.used

  // A single result can report several models. Never borrow the first model
  // or sum their token counts, even when only one entry happens to exist.
  const reported =
    tokens(current?.maxTokens) ||
    tokens(models?.[model]?.contextWindow) ||
    (same && !largeWindow.test(model) && tokens(models?.[last.model]?.contextWindow))
  const large = largeWindow.test(model) || (same && largeWindow.test(last.model))
  const max = reported || (same && last.hint) || (large ? 1_000_000 : null)
  const estimated =
    (used !== null && (last.compacted || (measured === null && api === null))) ||
    (!reported && max !== null)
  const ratio = used !== null && max ? Math.min(1, used / max) : null
  const percent = ratio === null ? null : Math.round(ratio * 100)
  return { used, max, ratio, percent, left: percent === null ? null : 100 - percent, model, estimated }
}
