# Release highlights

[Full changelog in Chinese](CHANGELOG.md)

## 0.4.86 Custom avatars

- Choose Claude or DeepSeek in Settings → Personalization → Avatar. Hover to preview the animations, including the original whale tail from DeepSeek Harness. Your model and output style stay the same.
- Choose a still image and a thinking animation independently, or add your own PNGs and GIFs. With multiple images, CCG picks one at random each time the avatar appears and keeps it throughout that thinking step. Reduced motion uses the still image.
- The home screen, setup, window, tray and notifications use your avatar. Notifications keep their task symbols.
- Theme exports include the selected avatar and its images. Older themes preserve your current avatar. Different avatars with the same name are saved separately.
- Fixed a problem where Escape and unsaved changes prompts could stop working after quickly reopening Settings.

## 0.4.85 Message alignment and vertical controls

- The time summary and reply text now line up with the left edge of the composer, including in narrow windows and split views.
- Buttons on both sides of the conversation stack vertically, one line of text apart. Spacing follows the text size. Message bubbles stay in place when you hover to edit, copy or insert a queued message.
- In main chats, side chats and subagent replies, the top button copies the text and the bottom one copies the reply as an image.

## 0.4.84 Resuming tasks after updates, reply images and editable references

- Starting with this version, CCG checks saved progress and resumes unfinished chats after manual and automatic updates, including chats in the background. Restarts wait for active tools, subagents and pending approvals.
- Hover over a reply to copy its text or a JPG with tables, code and charts intact. The two buttons sit side by side in main chats, side chats and subagent reports.
- Paste a URL or local path to create a link. Click a link or reference in the composer to edit it as text, or press Ctrl+Shift+V to paste plain text.
- Approval requests and questions now show a 120-second countdown by default. Clicking, typing or scrolling cancels it for that request. Unattended requests are declined and questions are skipped. Adjust or disable the timer in Settings → General.
- Progress messages no longer collapse and reopen the activity log. Subagent activity appears above the report. Project lists fade at the scroll edges, with less space around Settings.

## 0.4.83 Project order, folder references and title bar notifications

- Drag a project up or down in Projects, or focus its name and press Alt+↑ or Alt+↓. New projects appear at the top. CCG saves the order on this device. Chats within each project and in Recents still appear newest first.
- Drag a project name into the main or side chat to insert a folder reference in your draft. Press Esc to cancel the drag.
- The title bar shows ✅ for completion, ❓ for a question, ❗ for approval or confirmation, and ❌ for an error. With previews off, it shows only counts for chats needing attention and completed chats.

## 0.4.82 File references, chat notifications and folding

- Copy files or folders in File Explorer or CCG and paste them as references into the main or side chat. You can paste several at once. Copied image files become path references. Pasted screenshots still attach as images in the main chat.
- Drag file and folder links from messages or file paths from the right panel into either chat input. Press Esc to cancel. Folder links now have a Copy folder action.
- The new Other chats while CCG is in focus option in Settings → General → Notifications is on by default. Turn it off to see only unread indicators while using CCG. Notifications still appear when you switch to another app.
- The work section collapses as the final reply starts. The transition is smoother and does not repeat when the reply finishes.
- Changes opens a single file by default and keeps multiple files collapsed. Diffs no longer have extra space above or below the code. Long lines still scroll horizontally without a visible scrollbar.

## 0.4.81 Resuming tasks, dragging folders and notification icons

- After you click Continue, CCG folds the work before and after the interruption into one section when the final reply arrives. Expand it to see the interruption and tool calls. This also works when you reopen a chat before continuing.
- Drag a local folder link by its icon or text to copy the folder to File Explorer or another app that accepts folders. The original stays in place. Click the link to open the folder.
- Monochrome Claude icons in Windows notifications distinguish main tasks, subagents, side chats and different approval requests. With previews off, icons only indicate completion or a need for attention.
- Tool icons now share an animation cycle. Web Fetch arrows move down individually, the Web Search globe varies its speed and the plan mode arrow appears one stroke at a time.

## 0.4.80 Manual subagents and follow-up messages

- Type `/subtask` followed by a task to start a subagent in the background while you keep chatting. Open Subagents to check progress or stop it independently. The result appears in the main chat, with the full activity in the subagent view.
- Stop interrupts the current task and marks pending follow-ups as Unsent. You can edit them without losing your draft. Unsent messages stay in the current window and never resend automatically.
- Hover over a pending message to slide it left and reveal Insert now and Copy. Insert now brings all waiting messages into the conversation in order. The timer keeps running and no interruption notice appears.
- Completed chats now show a more prominent ✅ before the chat name in the Windows taskbar.

## 0.4.79 Sidebars, chat branches and time spent

- History and Settings share a width. Drag either divider to resize or double-click to reset. Search results keep their own width.
- After `/fork` or `/branch`, the composer shows that the next message will start a new branch. Cancel before sending to keep the draft in the original chat.
- Usage shows total time and daily trends. Subagents and shared branch history count only once. Missing durations are estimated from message timestamps.
- The timer on the right counts the current tool group. Total turn time appears when the reply finishes. Status transitions are more consistent, and continuing a task goes straight to Thinking.
- Files in Changes start collapsed. Click a row to expand it. Clicking an image reference no longer selects its text.
- Enable or disable the PowerShell tool in Preferences, or restore the Claude Code default.
- When you return after an update, review all releases since your previous version. Only the latest starts expanded.

## 0.4.78 Reviewing changes, continuing a task and copying charts

- Changes opens in the side panel with a summary and a separate card for each file. Use the arrows to jump between edits, inspect character-level highlights, quote a line or open the file at the selected change.
- Lines stay unwrapped by default. Separate blocks scroll horizontally on their own. Each context control takes one line. Retrying a failed edit no longer hides later changes to the same file.
- When a task is interrupted and the composer is empty, select Continue to pick up where you left off. No extra user message appears in the conversation.
- Right-click a local file link to copy the file or drag it into File Explorer. Dragging a file is less likely to select the link text.
- Bar and line charts support up to 256 categories. All horizontal labels appear by default, with an option to show fewer. Copy a chart as a PNG including data beyond the visible area.
- Show less stays in reach in long project lists. Tool icons, timers and follow-up messages transition more smoothly. Menu icons stay in place when first opened, and retry notices are shorter.

## 0.4.77 Chat search, history sidebar and Claude thinking icon

- `Ctrl+K` and `Ctrl+F` search user messages and final replies by default. Turn on “Include intermediate steps” to search progress updates, tool file names, commands and errors.
- Each chat shows up to three single-line previews. Select one to jump to the message without losing your place in the results. Gold highlights mark matches without a vertical line.
- Drag the sidebar edge to resize it or double-click to reset. The sidebar widens during search and remembers separate widths for browsing and searching.
- Restored the original frame-by-frame animation. Each frame lasts 140 ms, eliminating the pause as the icon shrinks. Centering, zoom and blur are unchanged when switching between Claude and tool icons.

## 0.4.76 Turn review, full-text search and draft recovery

- Open Changes next to the elapsed time to review edits by file, see line counts and quote a line in a follow-up. Undo checks the edit history and current file first. Incomplete records or conflicts leave the file untouched. Open detected test runs to inspect the original output.
- Search messages, file names and errors across chats with `Ctrl+K`. Filter by project, date or tag and select a match to jump to the message. `Ctrl+F` also finds earlier messages that have yet to load in the current chat.
- Main and side chat drafts, including pasted images, stay on this device and reappear after a restart. Sending or clearing a draft removes it. Restoring a draft never sends it.
- Right-click a chat to rename it, add tags or export Markdown. Custom names take precedence over automatic titles and leave the original history intact.

## 0.4.75 Command notices, taskbar titles and word wrap

- Local commands such as `/autocompact` show a single muted notice. The previous reply stays visible even if you send the command as a task finishes or reopen the chat later.
- The taskbar shows `✓ Chat name` when a background chat finishes. It lists up to two chats, prioritizing those that need attention. Turn off notification previews to show only status and counts.
- Long commands wrap by default. Use the wrap button to scroll horizontally. Copying preserves the original command. Scrollbars no longer cover the controls in narrow windows.
- The Claude icon now contracts smoothly throughout its one-second loop. Tool icons stay centered on it during transitions, with the same zoom and blur effects.

## 0.4.74 Tool icons and chart labels

- When a tool finishes, its timer disappears immediately. The status icon slows down smoothly while Claude waits for the next step and stops when the turn ends.
- The Claude icon now appears as soon as thinking begins, without the three-second delay. Icons crossfade with a subtle blur while the tool title and file preview stay in place.
- Fixed dates containing the digit 1 getting cut off even when there was room. Bar and line charts keep horizontal labels where possible and tilt them or turn them vertically on narrower screens.

## 0.4.73 Plugin list and update indicators

- Installed plugin names appear from local records while Claude Code checks their status. Switching tabs or reopening the page reuses recent results. Select Refresh to check again.
- Installed plugins now fit on one line. Select a name to see the description, source, version and uninstall action. Search still matches collapsed descriptions.
- The update arrow appears beside the switch only when the local marketplace catalog confirms a newer version. Expand the row to compare versions. Refresh the catalog from Marketplaces.

## 0.4.72 File tabs, plugins and hooks

- Open multiple files in the right panel. Tabs keep their scroll positions and PDF zoom levels. Reopening a file selects its existing tab. Middle-click a tab to close it or press `Ctrl+W` with the preview focused.
- Open Settings → Plugins or type `/plugin` to discover, install, enable, disable, update and remove Claude Code plugins and mods. You can also manage marketplaces.
- Open Settings → Hooks or type `/hooks` to search by source and edit user, project and local rules. Jump from a plugin hook to its plugin. Managed events are read-only.
- When Claude Code streams compaction progress, the status line shows estimated output tokens for that operation. Only “Context compacted” remains when it finishes.

## 0.4.71 Tool timers and activity indicators

- Foreground commands, file reads, searches, web requests and MCP calls show elapsed time after 8 seconds. Each parallel call has its own timer. Approval waits are excluded. File writes and edits have no timer.
- When a tool finishes, its icon stops moving and its timer disappears. The title stays visible in both the main chat and subagent views. Expand the activity to see commands still running in the background.
- After a tool finishes, the Claude icon appears after 3 seconds of continuous thinking or 10 seconds without progress. Short pauses keep the tool icon still.
- File links highlight the target line and its number in gold. System prompts now appear without an entrance animation.
- Fixed a second automatic restart that could follow a manual update. After an update or a canceled restart, automatic updates wait for the next check in 12 hours. Manual updates remain available.

## 0.4.70 Personalization and focused replies

- Choose background and accent colors independently in Settings → Personalization. Adjust colors separately for light and dark mode, choose a chat wallpaper and set its opacity.
- Share a complete style in one `.ccg.css` file. Import to apply, undo the last change, or edit CSS in Settings.
- The Output style menu describes each option. Select native `Concise` or use `CCG Concise` to lead with the result and keep relevant evidence, risks and verification in new chats.
- Usage reuses local totals for unchanged files across restarts and date changes. It keeps your time range, metric and expanded model when switching settings pages. Refresh at the top right to update the figures immediately.
- Usage, MCP servers, Skills, System prompts, CLAUDE.md and Memory share consistent headings, sections and lists.
- Automatic updates wait quietly for idle time and preserve hidden or minimized windows on restart. Update details now sit directly under the version.

## 0.4.69 Open projects directly

- Chart labels share space and wrap when needed. Eight data rows fit at typical window sizes. Native WebView2 overlay scrollbars keep the layout steady as content grows.
- Pasting 500 characters or 10 lines in either chat folds the text into a quote and sends the full content. Press `Ctrl+Shift+V` to paste plain text.

- Select or drop a folder to connect to Claude Code immediately. CCG also skips its folder trust prompt when opening a project from Explorer or resuming a session.
- Global history stays isolated. Opening a folder keeps the current tool approval mode and does not enable Bypass Permissions.
- Reopening Settings immediately after switching projects now loads the new session’s instruction editor.
- **Open only projects you trust.** Project settings can run hooks and connect to MCP servers when Claude Code starts.

## 0.4.68 Charts and media previews

- View bar, line and doughnut charts in replies and switch to a table for exact values. Zoom in on mind maps, flowcharts and sequence diagrams. Flowcharts use wider decision diamonds and wrap long questions.
- Open image and video links in full screen. Play audio or embed media in replies. The player in the title bar controls one file at a time across chats and subagents.
- File links can jump to a line. Plain paths remain text. A missing file message disappears after two seconds.
- Inspect request errors without losing a new draft or its attachments. Choose Retry to resend the original message and attachments in the main or side chat.
- Pending instructions stay below the current progress in the order sent. Foreground commands show their own timer after eight seconds, even when the description is shortened.
- Collapsed tasks hide goal details. Model names can use more of the available space below the message field.
- The English and Chinese CLAUDE.md templates give shorter reporting and citation guidance and ask Claude to check subagents and background work before reporting completion.
- Open Settings → About → Changelog to browse this release and earlier updates offline.

## 0.4.67 Background tasks and final reports

- Progress stays visible until background work finishes. Repeated updates then collapse into one timeline entry, leaving the final report and tables in the chat.
- Inspect commands that are still running below the reply.

## 0.4.66 First-run setup and home screen

- Setup steps slide horizontally. The home screen has a new greeting and the About page has clearer project links.

## 0.4.65 Chat preferences and usage

- Explore usage over 7, 30 or 90 days, adjust chat preferences and customize notifications.

## 0.4.64 Setup and update reminders

- Check for updates, configure Claude Code and select models during setup. Choose a default workspace and get daily update reminders.

## 0.4.63 Subagent hierarchy

- Follow nested subagents in the activity bar and open each agent’s work separately. Find the project and send feedback from About.

## 0.4.62 Progress and running tasks

- Keep progress visible while work is in flight. Queued instructions pulse gently until Claude starts processing them.

## 0.4.61 Continuous PDF scrolling

- Read PDF pages in sequence, track the current page and keep your place when zooming.

## 0.4.60 Queued instructions

- Pending instructions use a lighter message bubble and a fine border.

## 0.4.59 Project switching and progress

- Switch to one of five recent projects. Intermediate reports stay visible while subagents and workflows run.

## 0.4.58 Image previews and timing

- Image previews wait for replacement images to load before resizing the chat.

## 0.4.57 Background progress

- Intermediate updates no longer collapse the conversation while background tasks are running.

## 0.4.56 Custom file links

- Markdown links to local files keep their custom labels.

## 0.4.55 Tool titles while thinking

- The last tool name remains visible when the thinking indicator appears.

## 0.4.54 Thinking and tool history

- Brief pauses after tool calls keep the tool name visible before showing the thinking indicator.

## 0.4.53 Conversation titles

- The sidebar gives conversation titles more room while keeping status icons and sort order.

## 0.4.52 Missing files

- Missing files show a notice at the top of the window without marking the conversation as failed.

## 0.4.51 Removing conversations

- Conversations show progress while moving to the Recycle Bin and stay in the list if removal fails.

## 0.4.50 System prompts

- Create and edit system prompts or import UTF-8 text and Markdown files in Settings.

## 0.4.49 Update checks

- CCG and Claude Code cache their update checks separately. Refresh the result manually at any time.

## 0.4.48 Project management

- Move a project’s local conversations to the Recycle Bin while keeping the project files.

## 0.4.47 Tool lists and file references

- Only newly added tools animate in expanded groups. Reduced motion settings are respected.

## 0.4.46 Background tasks and chat

- Fixed a drag-and-drop issue after restarting for an update.

## 0.4.45 Copying images and PDF pages

- Copy full-size images and entire PDF pages from the context menu.

## 0.4.44 Reply preferences

- Updated the English and Chinese CLAUDE.md guidance for acknowledging messages and follow-up instructions.

## 0.4.43 Update progress

- See download progress as a percentage and hover for the downloaded and total sizes.

## 0.4.42 Taskbar titles

- Keep the conversation or project name in the taskbar when switching windows or minimizing CCG.

## 0.4.41 Updates and window restoration

- CCG checks for updates every 12 hours and supports manual refresh.

## 0.4.40 Application updates

- Check for stable releases and install updates from General settings.

## 0.4.39 Workflow status

- Background activity and the workflow sidebar show the same task titles and identifiers.

## 0.4.38 Quoting selections

- See a short excerpt in the draft and expand the full selection and source after sending.

## 0.4.37 Conversation preferences

- The portable app includes the default notification sound for offline use.

## 0.4.36 Background activity

- Expand background activity by category and focus on one category at a time.

## 0.4.35 Memory settings

- Control automatic memory with one global switch while preserving existing project overrides.

## 0.4.34 Searchable settings

- Open Settings from the sidebar and search for an option by name.

## 0.4.33 Conversation state

- Fixed a case where finishing a background task made a newly sent message appear idle and editable.

## 0.4.32 Model switching

- Keep the preferred reasoning effort when switching models and check the effective setting on hover.

## 0.4.31 Claude Code compatibility

- Browse local history with older Claude Code versions that lack safe mode.

## 0.4.30 Portable Windows build

- Run CCG from one Windows x64 executable. Third-party notices are available in Settings.

## 0.4.25 Sessions and permissions

- Global history connects in an isolated directory. Trusted projects connect automatically when opened.

## 0.4.12 Conversation titles

- The title bar shows the current conversation name and uses the first message while a title is being generated.
