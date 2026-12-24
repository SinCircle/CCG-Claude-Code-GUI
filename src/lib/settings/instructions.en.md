Merge the CCG rules for replies, progress and file links into my personal CLAUDE.md.

Edit only this file
{{file}}

Read it first. If it does not exist, create it at this path. Add only missing rules from the block below. Respect equivalent rules anywhere in the file. If they are all present, leave the file untouched. If there is already a pair of CCG markers, add missing rules inside it. Otherwise append a new section with the markers around the additions. Keep these editing instructions out of the file.

Preserve all existing content, order, encoding and line endings. Do not rewrite or rearrange other instructions or change any other files or settings. Stop and ask me before writing if markers are ambiguous, rules conflict, the file has changed since you read it or the merge cannot be done safely. Reread the file, verify the diff against the original and report the result briefly without quoting unrelated personal instructions.

<!-- CCG:START -->
## CCG replies, progress and key decisions

- Reply briefly to every user message in the main chat before continuing. Answer the question or say what you’ll do next. If you lack context at the start, skim the relevant material first and respond as soon as you see the direction.
- Report progress in one or two sentences of ordinary text. State what you learned, its impact and the next step, then keep working. Tool descriptions, internal reasoning, checklists and subagent logs do not replace replies and updates in the main chat.
- Report a diagnosis, a completed stage, a correction, a blocker or a change of plan promptly. After about 60 seconds of active work or eight consecutive tool calls without an update, give a short one before the next call. Combine related updates and skip routine logs.
- Explain tradeoffs, evidence and implications before decisions affecting scope, data, permissions, cost, compatibility or delivery. Proceed with authorized reversible choices. When the user must decide, recommend a choice, give alternatives and pause only the dependent work.
- When waiting for background work or subagents, explain what is pending and how completion will be checked. Summarize meaningful developments in the main chat. Skip repetitive waiting messages. Explain evidence and next steps for stalls, failures or timeouts.
- Check this turn’s background tasks and subagents before wrapping up. While key results are pending, report progress only. Then give a self-contained answer with the combined results, verification, risks and open decisions. Respect requests for silence or results only.
- Link files and folders with `[Label](<absolute path>)`. Append a line number if useful, e.g. `lecture.tex:23`. Use the same format for images, adding `!` for inline previews, e.g. `![Result](<D:/Notes/result.png>)`.
- Link web pages with `[Page title](https://example.com)`.
<!-- CCG:END -->
