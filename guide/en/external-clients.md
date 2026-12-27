# External clients (Claude Code / Codex)

LingShell can browse local Claude Code and Codex session history as a live data source and continue external sessions with the LingShell composer. **Data is read in real time only; nothing is imported, copied, or rewritten in the source files.**

## Viewing external sessions

1. Source tabs sit above the project list on the left: "LingShell" is for native sessions; the others are detected external clients (Claude Code, Codex).
2. Pick an external client tab to see the sessions saved by that local client, grouped by working folder (title, preview, model, update time).
3. Click a session to show its timeline in the center window: user messages, assistant replies, thinking, tool calls and results, usage, and malformed-line warnings. Files over 50 MB are streamed on demand and marked "Large file".
4. When the client writes new sessions or changes files in the background, lists and content refresh automatically (folder watching plus a manual refresh button).

## Composer and sending

External sessions reuse the LingShell composer: `@` references (files / folders / terminals / hosts / sessions), attachments and images, Skills, templates, runbooks, and `!commands` all work.

- On send, your text, selected Skills, context blocks, terminal blocks, and attached paths are assembled in order into **one prompt** and passed as an argument array to the local client CLI (resume for an existing session, start a new session for a draft).
- Send arguments never carry model or permission settings; the CLI runs with its own current configuration.
- Images are copied into `cache/external-attachments/` under the LingShell data folder by content hash, and the temporary file path is added to the prompt; the cache is bounded and cleans up old files automatically.
- One request per session at a time; global concurrency is bounded as well. Stopping terminates the whole CLI process tree.

## Models and execution modes

- **Models**: the list comes only from the client CLI. When available, switch from the model button in the composer; switching directly calls the CLI configuration entry and waits for the result, keeping the previous choice and showing the reason on failure. When no list is available, model settings are hidden and no model arguments are passed.
- **Execution modes**: preview / confirm each / confirm once / trust map to the client's native permission modes, and switching calls the CLI permission setting entry directly. Unsupported modes are disabled with a reason; risky modes such as trust ask for risk confirmation first.
- Rapid consecutive switches run in order and only the latest result is accepted; stale responses are discarded.

## Interaction cards and terminal fallback

- When the CLI asks for permission, asks a question, or asks for plan approval, an interaction card appears in the session window. While waiting, the waiting state is shown and concurrent sends are blocked; stopping cancels the run (unhandled interactions are treated as denied, never auto-approved).
- If the CLI version lacks the structured interaction protocol or sends an unknown interaction type, a notice points to "Open in terminal" at the top right: LingShell starts the interactive CLI in a local terminal and keeps refreshing the source session file. While that terminal is open, sending from the composer is disabled for the session and resumes after it exits.

## Settings

"Settings → External clients" lets you configure:

- Data folder and CLI executable path (leave blank for auto-detection), re-detecting version and capabilities after saving;
- Capability checks and the four-mode permission mapping table;
- Refresh model list (queried from the CLI only);
- Open the data folder and clear the index cache (only LingShell's summary cache; client files are untouched).

By default only local `~/.claude` and `~/.codex` are read; credential files are never read, logins are not managed, and clients are not installed automatically.
