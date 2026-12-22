// Keep the prompt readable to Claude and reversible from its transcript.
// A quote consumes all its lines before any nested attachment syntax is read.
export type Quote = { source: string; text: string }
export function quoteMention({ source, text }: Quote) {
  const body = text.replace(/\r\n?/g, '\n').replace(/^/gm, '> ')
  return '[Quoted from ' + source.replace(/\s+/g, ' ').trim() + ']\n' + body + '\n[/quote]'
}

const pattern = new RegExp(
  [
    /\[Quoted from (?<source>[^\n\r]+)\]\r?\n(?<body>(?:> [^\n\r]*\r?\n)+)\[\/quote\]/,
    /@"(?<file>[^"\n\r]+)"/,
    /(?<![a-zA-Z0-9_.+%-])@(?<bare>[^\s"'<>，。！？；、\[]+)/,
    /\[Image #(?<image>[1-9]\d*)\]/,
    /\[Claude Code session: (?<title>(?:\\.|[^\\\]\n\r])+)\]\(<(?<transcript>[^<>\n\r]+\/(?<sessionId>[a-fA-F0-9-]{36})\.jsonl)>\)/,
  ]
    .map((token) => token.source)
    .join('|'),
  'gu',
)

export function* referenceTokens(text: string) {
  for (const match of text.matchAll(pattern)) {
    const { source, body, file, bare, image, title, transcript, sessionId } = match.groups!
    yield {
      raw: match[0],
      index: match.index,
      path: file || bare || transcript,
      bare,
      image: image ? Number(image) : undefined,
      sessionId,
      title: title?.replace(/\\(.)/gu, '$1'),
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
