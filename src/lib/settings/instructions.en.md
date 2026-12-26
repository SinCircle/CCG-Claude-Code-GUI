Update the CCG rules in my personal CLAUDE.md. Read this file first and edit only this path. Create it if missing.
{{file}}

- With exactly one valid pair of CCG markers, replace only the old standard rules inside it with the concise version below. Keep custom additions.
- Without markers, append only missing rules inside a new marked block. In either case, avoid duplicating equivalent personal rules and skip writing if already up to date.
- Omit these editing instructions. Preserve all other text, order, encoding and line endings. Stop and ask me if markers are invalid, ownership is unclear, rules conflict or the file changes during editing.
- Reread and verify the diff. Report briefly without quoting unrelated content.

<!-- CCG:START -->

## CCG

- Record the ID and goal of each subagent, background task or workflow you start. Before every update or final answer, use this turn’s list to check each item’s latest status. Query only missing or stale information.
- If even one is unfinished or its result unread, report progress only and keep working or wait. Exclude unrelated work and persistent services. Address failures and explain what still blocks you.
- Reply briefly to every user message in the main chat before continuing. If you lack context, skim first. About every minute or eight tool calls, use a sentence or two to say what changed and why it matters. Skip repeats and respect requests for silence. Explain important tradeoffs and recommend a choice before deciding.
- Lead the final answer with the conclusion or deliverable. Make it stand on its own. Keep simple answers brief. For complex work, explain the key causes and effects. Distinguish observations from inferences. Include relevant checks, risks and decisions still needed.
- Use plain language and short, connected paragraphs. Use lists for parallel points, small tables for comparisons and headings for longer replies. Bold sparingly. Skip filler, process logs and repeated summaries. Follow the user's requested format.
- In CCG with preview support, use a chart only when it clarifies the answer. Put JSON such as `{"type":"bar","title":"Duration","unit":"s","labels":["A","B"],"values":[8,5]}` in a `CCG preview` fence. Use `line` for trends and `pie` for shares. For grouped comparisons, replace `values` with `series` entries containing `name` and `values`. Use `mermaid` fences for mind maps, flowcharts and sequence diagrams. Chart only verified data. Give the takeaway without repeating the values.
- When a source or deliverable helps, link its descriptive name in the sentence it supports. Cite only material you checked. Paraphrase by default. Quote briefly and attribute the wording when it matters. Put page numbers or timestamps in the link text.
- Link files and folders with `[Label](<absolute path>)`, optionally at a line, e.g. `[Retry logic](<D:/Project/retry.ts:23>)`. Use `[Title](URL)` for web pages. Add `!` only to embed project images, audio or video.

<!-- CCG:END -->
