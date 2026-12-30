# External clients (Claude Code / Codex)

LingShell can browse local Claude Code and Codex session history as a live data source and continue external sessions with the LingShell composer. **Data is read in real time only; nothing is imported, copied, or rewritten in the source files.**

## Viewing external sessions

1. Source tabs sit above the project list on the left: "LingShell" is for native sessions; the others are detected external clients (Claude Code, Codex).
2. Pick an external client tab to see the sessions saved by that local client, grouped by working folder (title, preview, model, update time).
3. Click a session to show its timeline in the center window: user messages, assistant replies, thinking, tool calls and results, usage, and malformed-line warnings. Files over 50 MB are streamed on demand and marked "Large file".
4. When the client writes new sessions or changes files in the background, lists and content refresh automatically (folder watching plus a manual refresh button).

## Composer and sending

External sessions reuse the LingShell composer: `@` references (files / folders / terminals / hosts / sessions), attachments and images, Skills, templates, runbooks, and `!commands` all work.

- On send, your text, selected Skills, context blocks, terminal blocks, and attached paths are assembled in order into **one prompt** and delivered into a persistent CLI process over the client native protocol: Claude Code uses a persistent `--output-format stream-json --input-format stream-json` session, Codex uses an `app-server --stdio` JSON-RPC session. Existing sessions resume automatically, and new chats bind the session id when finished.
- Sending itself never carries model or permission arguments; switching models / execution modes uses separate native control requests.
- Images are copied into `cache/external-attachments/` under the LingShell data folder by content hash, and the temporary file path is added to the prompt; the cache is bounded and cleans up old files automatically.
- One request per session at a time; global concurrency is bounded as well. Stopping interrupts the current turn via the native protocol and terminates the CLI process.

## Timeline and interactions

- The session timeline reuses LingShell native message bubbles, assistant avatar, thinking and tool-call components; tool output is paired to its call id and shown with the tool name instead of using the internal call id as a title.
- When the CLI asks for permission, asks a question, or asks for plan approval, an interaction card appears in the session window. Question cards reuse the native LingShell question UI (multiple questions, multi-select, and free text); while waiting, concurrent sends are blocked and stopping cancels the run (unhandled interactions are treated as denied / cancelled, never auto-approved).
- Permissions, questions, and plans are handled entirely in the UI through native `control_request` / JSON-RPC server requests — no need to launch the CLI in a terminal.
- Subagent progress, status, and results are shown in the top-right "Subagents" dropdown (the same interaction as native sessions) instead of being expanded inline in the timeline; Claude background-subagent `<task-notification>` completion messages are folded into the matching subagent result and never shown as user message bubbles. Async-launched subagents show as running until their completion notification arrives.
- Codex subagent rollouts are not listed as separate sessions on the left; they are grouped under the parent session's subagent view. Inherited parent context and Codex-injected context messages are filtered out so only real conversation is shown, and `.jsonl.zst` compressed rollouts plus forked / continued session prefixes are supported.
- External session rows in the left list show running / awaiting / failed state dots, consistent with native sessions.

## Models and execution modes

- **Models**: the list comes from the native protocol handshake (Claude `initialize` models, Codex `model/list`). The model button in the composer switches via native control requests (Claude `set_model`, Codex thread model / next-turn override) and waits for confirmation, keeping the previous choice and showing the reason on failure.
- **Thinking level**: when the model metadata advertises native effort levels (Claude `supportedEffortLevels`, Codex `supportedReasoningEfforts` / `defaultReasoningEffort`), a thinking-level button appears in the composer; switching runs through the native protocol (Claude `apply_flag_settings` then reads back `get_settings`, Codex writes the thread config and overrides `effort` on the next `turn/start`). Unsupported levels are rejected with a reason, and the button is hidden when the current model does not support effort levels.
- **Execution modes**: use the client native permission modes directly with no LingShell four-tier mapping. Claude exposes `default` / `acceptEdits` / `plan` / `bypassPermissions` / `auto` / `dontAsk` (switched with `set_permission_mode`); Codex exposes 9 combinations of sandbox (`read-only` / `workspace-write` / `danger-full-access`) × approval policy (`untrusted` / `on-request` / `never`). Unsupported options are disabled in the menu with a reason; risky modes such as `bypassPermissions` or `danger-full-access / never` ask for risk confirmation first.
- Rapid consecutive switches run in order and only the latest result is accepted; stale responses are discarded.

## Quota and usage

The usage button on the right side of the composer footer opens a "Quota & usage" panel backed by the client's native protocol:

- **Plan quota**: Claude reads the 5-hour / 7-day quota windows from `get_usage` and updates them live from `rate_limit_event`; Codex reads `account/rateLimits/read` and listens to `account/rateLimits/updated`. Each window shows used / remaining percent, reset countdown, and extra-usage amounts, plus the plan type and credit balance; when no plan quota is available or the account is not logged in, a note is shown without hiding session usage.
- **Session usage**: shows accumulated cost, total tokens, input / output / cache read / cache write / thinking tokens, and context used / limit / remaining. Claude data comes from `get_usage`, `get_context_usage`, and `result` frames; Codex data comes from `thread/tokenUsage/updated` and `account/usage/read`.
- Updates arrive live while a turn runs; opening the panel or clicking refresh re-reads from the CLI (short-lived cache; manual refresh bypasses it).

## Settings

"Settings → External clients" switches clients with horizontal tabs at the top (instead of stacking every platform vertically). Each tab lets you configure:

- Data folder and CLI executable path (leave blank for auto-detection), re-detecting version and capabilities after saving;
- Native protocol handshake results, capability checks, and the client native execution-mode list;
- Refresh model list (queried from the CLI only);
- Open the data folder and clear the index cache (only LingShell's summary cache; client files are untouched).

By default only local `~/.claude` and `~/.codex` are read; credential files are never read, logins are not managed, and clients are not installed automatically.
