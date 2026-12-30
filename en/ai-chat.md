# AI chat & execution

The left pane is the AI chat, the right pane is your terminals and hosts. The AI does not just hand you advice in a chat box — it **works in the terminal**: reads command output, decides the next step, edits files, inspects hosts. Every command that touches a machine needs your approval, and everything is logged.

![Projects panel, AI chat and terminal working together](../assets/ai-chat.png)

## What you get

- **Pick a role first**: the Agent button in the bottom bar, or `@` in the composer, switches between Development (default) and Ops. The role shapes the system prompt and working habits — see [Agents & subagents](agents.md).
- **Work through conversation**: the AI can run commands, read logs, edit files, query databases and drive containers; results flow back into the conversation.
- **Voice input**: after initializing the local recognition model in Settings → Voice input, a mic button appears before the send button in the composer. Click it to dictate with local streaming transcription, live text and animation; recording stops after a configurable pause (3 seconds by default), at the 120-second limit, or manually. On stop, AI can polish the transcript (falling back to the raw text on failure or timeout) and insert it at the cursor while keeping existing drafts—without sending automatically. Audio and transcripts are processed in local memory only: never uploaded, written to disk, or logged.
- **Voice commands**: end an utterance with a standalone command: send, send message, send it now, or just send strips the command and sends immediately; newline inserts a line break; cancel or never mind discards the transcript; restart discards it and starts recording again. Works in both the main composer and the floating ball quick input. Saying only "send" sends the existing draft, and terminal commands starting with `!` are never executed automatically.
- **Approval cards**: before executing, the AI shows the command, its impact and the risk. You approve, reject, or narrow it down to a read-only command. Cards left unanswered for 5 minutes are denied by default; change it to allow by default under Settings → AI & Security.
- **Execution plans with progress**: multi-step work can be laid out as a plan you approve; you may also delete individual steps. A progress bar above the composer shows which step is running and which are done.
- **Subagents**: parallel work runs in the background while the main chat continues; inspect them in the title bar, stop one or all.
- **Rollback**: write operations must come with an undo command; the run log can replay it in one click.
- **Run log**: time, host, command, exit code, duration and whether it was rejected — all recorded and exportable.
- **Context management**: long sessions are compacted automatically; hover the context ring in the bottom bar for used / window / auto-compaction threshold, click the ring (with confirmation) or "Compact now" in the notice to compact manually; you can also reset or fork a session.
- **Thinking depth**: every model offers off / low / medium / high, default per profile and overridable per session; "Off" sends no thinking parameter. High / medium / low levels show different speeds and densities of current and leaking arcs around the model slider; turn them off under UI effects and they become a static gradient.
- **Usage details**: the four bottom-bar metrics (tok/s, cache rate, total tokens, context) each explain themselves on hover — this request, cache hit / miss, request count and cost, context usage.
- **Projects**: a project groups sessions as a management unit with a root folder and extra folders; each session keeps its own working folder while project memory and automatic progress are shared. The Projects panel supports history search, drag reorder, pin / archive — see [Projects, project memory and progress](projects.md).
- **Attachments**: drag in screenshots, paste images or attach log files; image preview supports copy / download / annotate and Markdown renders local images; built-in system screenshot (region / active window / fullscreen / all displays stitched, delayed capture, annotation, OCR, export, pin on top, default Alt+Shift+A) — see [System screenshot, annotation and pinning](screenshot.md).
- **Title bar**: after the first message, a new session gets a short title generated in the background from your request (forked / split sessions generate theirs from the latest summary, also in the background, without blocking chatting or switching); click the branch tag to switch local branches, or click the session name to switch recent sessions in the same project.
- **Skills / MCP / memory**: turn team conventions into Skills, wire external tools via MCP, save host facts as memory cards — the AI pulls them in when relevant.
- **Context references**: `#` points the AI at a specific terminal, host, past session or file; `@` switches roles.
- **`!` prefix**: a line starting with `!` runs directly in the current terminal, bypassing the AI.
- **Ask cards**: when the AI needs a decision it shows options (single or multi select) and continues after you choose.
- **Send terminal output to the AI**: select output in the terminal and hand it over as context.
- **Session search**: search inside a session, across sessions, and ask "how did we fix this last time?".
- **Exports**: session report (Markdown / HTML) and an incident post-mortem on a fixed template.
- **Notifications**: tray and system notifications when the AI finishes, a long command ends, or approval is needed.

## How to use it

1. **Configure a model**: Settings → Model → enter your own API key (BYO Key), pick provider and model. Without a key no model request is ever sent.
2. **Pick a role**: click the Agent button in the bottom bar and choose Development (default) or Ops; you can also switch with `@` later.
3. **Start a conversation**: type in the left pane; switch to the target terminal or host first so the AI knows where to work.
4. **Voice input**: initialize the local model in Settings → Voice input, then click the mic button to the right of the composer and start talking. Recording stops after a pause and inserts the text into the composer; end with a send command to send it directly.
5. **Read the approval card** before clicking allow. Write commands on production hosts require per-command confirmation.
6. **Watch the run log**: check each command's result; on failure just ask the AI to dig in.
7. **Wrap up**: revert the files changed this turn if needed, or export the session as a report.

## Safety boundaries

- The AI **never executes silently**: per-host approval by default, per-command confirmation on production, forced confirmation for dangerous commands. A role changes the way the AI works but never loosens these rules.
- Secrets never reach the model: they are redacted before sending.
- Voice audio and transcripts stay in local memory: never uploaded, written to disk, or logged. With "Polish after stop" enabled, only the transcribed text is sent to the configured model.
- Dry-run mode lets you see what the AI intends to do before anything actually runs.
- See [Security & settings](security.md).

## Related

- [Agents & subagents](agents.md) · [Terminal](terminal.md) · [Hosts & connections](hosts.md) · [Security & settings](security.md) · [Ops & troubleshooting](ops.md) · [Projects, project memory and progress](projects.md) · [System screenshot, annotation and pinning](screenshot.md)
