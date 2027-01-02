// Keep the prompt readable to Claude and reversible from its transcript.
// A quote consumes all its lines before any nested attachment syntax is read.
export type Quote = { source: string; text: string }
export function quoteMention({ source, text }: Quote) {
  const body = text.replace(/\r\n?/g, '\n').replace(/^/gm, '> ')
  return '[Quoted from ' + source.replace(/\s+/g, ' ').trim() + ']\n' + body + '\n[/quote]'
}

// Use a Markdown autolink in the draft and transcript. Removing the angle
// brackets leaves an ordinary editable URL, even after reloading the draft.
export function webAddress(text: string) {
  if (!/^https?:\/\/[^/\\]/i.test(text) || /[\s<>"\\\x00-\x1f\x7f]/.test(text)) return
  try {
    const url = new URL(text)
    if (url.hostname && !url.username && !url.password) return text
  } catch {
    // Incomplete addresses are still useful as plain text.
  }
}

const pattern = new RegExp(
  [
    /\[Quoted from (?<source>[^\n\r]+)\]\r?\n(?<body>(?:> [^\n\r]*\r?\n)+)\[\/quote\]/,
    /<(?<web>[a-zA-Z]{4,5}:\/\/[^\s<>"]+)>/,
    /@"(?<file>[^"\n\r]+)"/,
    /(?<![a-zA-Z0-9_.+%-])@(?<bare>[^\s"'<>，。！？；、\[]+)/,
    /\[Image #(?<image>[1-9]\d*)\]/,
    /\[Claude Code session: (?<title>(?:\\.|[^\\\]\n\r])+)\]\(<(?<transcript>[^<>\n\r]+\/(?<sessionId>[a-fA-F0-9-]{36})\.jsonl)>\)/,
    /\[(?<caption>[^\[\]\n\r]+)\]\(<(?<destination>[^<>\n\r]+)>\)/,
  ]
    .map((token) => token.source)
    .join('|'),
  'gu',
)

// A quote can contain literal examples of our own syntax. Keep their offsets
// in the editable draft, never insert escape characters into the user's text.
export function* referenceTokens(text: string, literal?: number[]) {
  const skip = literal?.length ? new Set(literal) : undefined
  for (const match of text.matchAll(pattern)) {
    if (skip?.has(match.index)) continue
    const { source, body, file, bare, image, title, transcript, sessionId, web, caption, destination } =
      match.groups!
    const href = web || destination ? webAddress(web || destination) : undefined
    if (web && !href) continue
    yield {
      raw: match[0],
      index: match.index,
      href,
      destination,
      path: file || bare || transcript,
      bare,
      image: image ? Number(image) : undefined,
      sessionId,
      title: title?.replace(/\\(.)/gu, '$1') ?? caption,
      quote: source
        ? {
            source,
            text: body
              .replace(/\r?\n$/, '')
              .replace(/^> /gm, '')
              .replaceAll('\r\n', '\n'),
          }
        : undefined,
    }
  }
}
