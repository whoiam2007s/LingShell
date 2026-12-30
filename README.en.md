# LingShell (灵壳)

> A thinking terminal and dev + ops workbench: AI investigates, executes and writes code, you stay in control.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#install)
[![Status](https://img.shields.io/badge/status-early%20preview-orange.svg)](#status)
[![CI](https://github.com/whoiam2007s/LingShell/actions/workflows/ci.yml/badge.svg)](https://github.com/whoiam2007s/LingShell/actions/workflows/ci.yml)

English · [简体中文](README.md) · [Feature guide](#feature-guide) · [Docs site](https://whoiam2007s.github.io/LingShell/)

LingShell is an open-source AI terminal workbench built for **two roles: developers and operators**. Pick a role in the session — **Development (default)** works like an engineer (read and change code, run tests, check CI); **Ops** works like an on-call engineer (evidence first, state impact and rollback before any change, read-only investigation by default). The role shapes the system prompt, working habits, and examples; execution modes still govern the safety boundary.

![LingShell main window: projects panel, AI chat and terminal](guide/assets/hero.png)

- **Two roles, one toolset**: built-in Development (default) and Ops agents, switchable from the bottom bar or with `@` in the composer. You can also write your own or import agents from Claude Code / Codex. Roles change how the AI works, never the safety boundary.
- **Background subagents**: split parallel work (reading code, scanning hosts, running tests) into subagents that run in the background while the main conversation continues. See what each one is doing in the title bar, stop one or all.
- **Local-first**: configuration, hosts, sessions, audit data, and credentials stay on your machine. Bring your own model API key.
- **Model-agnostic**: 18 providers (DeepSeek, Qwen, Kimi, GLM, Gemini, Ollama…), with model ids you can type in; three API protocols (Anthropic Messages / OpenAI-compatible / OpenAI Responses) are available for every provider, and a mismatch can be switched and retested in one click. Thinking depth (off / low / medium / high) is available for every model.
- **Live external clients**: switch to Claude Code / Codex tabs above the project list to read sessions saved by the local client in real time and view their timelines without importing or rewriting source files; continuing a conversation reuses the LingShell composer (attachments, `@` refs, Skills, templates/runbooks, `!commands`) and runs a persistent local CLI process over the client native protocol (Claude `stream-json` / Codex `app-server`). Model, thinking-level, and execution-mode switching happen in the UI, the footer shows plan quota consumption / remaining, session tokens / cost, and remaining context, and permission / question / plan requests appear as interaction cards.
- **Built for both coding and ops**: on the dev side — AI reads and writes code, runs tests, code-review roles, a Git panel (diff / stage / commit / branch / merge / rebase / stash / blame), error-to-editor jump; on the ops side — multi-host, file transfer, databases, Docker, Kubernetes, scheduled inspection, certificates, compliance, deployment review, logs, and troubleshooting.
- **Controllable by design**: app lock, secret vault, four execution modes (confirm each / confirm once / trust / dry run), command rules, per-host authorization, confirmation timeout default (deny or allow when permission / plan cards time out), AI review, time-limited sudo elevation, and local audit.

> Early preview (0.4.0-beta.4). APIs, configuration formats, and features may change. Try it in a test environment first.

## Features

### Pick a role first

- **Development (default)**: for repositories and local work. Reads and changes code, runs tests / builds, checks lint and type errors, explains failures, writes commit messages; can still connect to servers when needed.
- **Ops**: for production and hosts. Read-only investigation first (status, logs, disk, ports, processes), then a change plan with impact, verification, and rollback; writes on production hosts always ask.
- Both are editable agents (name / description / version / body): change them in Settings, create your own (global or project-only), or import from Claude Code / Codex. Switch from the bottom bar or with `@`; subagents inherit the current role.

### Development workflow

- Local terminals (Git Bash / PowerShell / cmd / WSL on Windows; native shells on macOS / Linux) and SSH terminals.
- **Collapsible terminal panel**: use the "Terminal" toggle in the title bar, the hide button on the panel, the command palette, or `Ctrl+Alt+T` to hide / restore the whole right-hand terminal area. Hiding only changes visibility — terminal sessions, SSH and AI execution keep running, and reopening restores the previous width, tabs and split layout.
- AI chat, tool calls, approval cards, four execution modes, execution plans with a progress bar, rollback plans, audit trail, per-turn file changes and undo.
- Fork from any message (the new session starts with a model-generated summary of the previous session plus the last 3 turns verbatim; the title is generated from that summary in the background), continue in a new session from a summary (same background title rule), and new sessions get a short, clear title generated from your first request in the background (never blocking chatting or switching); thinking depth in four levels (off / low / medium / high, per profile and per session; the slider shows current and arc effects of different strength, turnable off under Appearance); automatic context compaction plus manual compact from the notice or the context ring in the footer.
- Git panel: diff, stage / commit, branch / merge / rebase / stash / blame, AI commit messages.
- Error location (`file:line` / VS Code Remote), config explanation, API debugger (SSE / streaming / file download), local/remote Docker and K8s.
- Split panes, broadcast input, pinned/colored/renamed tabs, tmux session persistence, command success/failure marks, history, completion, quick commands, composer, keyword highlighting and alerts.
- **Voice input & voice commands**: initialize the local model in Settings → Voice input, then use the mic button in the composer for local streaming dictation; after stopping, AI can polish the text and insert it as a draft. End an utterance with a standalone command (send / newline / cancel / restart) to control sending or re-recording; available in both the main composer and the floating ball quick input.
- **Projects**: group sessions working on the same thing; a project records a root folder and extra folders (display only), each session keeps its own working folder, and what is shared is project memory and automatic progress. The Projects panel filters by project name / session title and supports drag reorder, pin / archive.
- **Chat & screenshots**: click the branch tag in the title bar to switch local branches, click the session name to switch recent sessions in the same project; built-in system screenshot (region / active window / fullscreen / all displays stitched, delayed capture, annotation, OCR, export, pin on top, default Alt+Shift+A); image preview supports copy / download / annotate and Markdown renders local images.
- Attachments/images, Skills, MCP, memory base, cross-host questions, host dashboard.

### Operations workflow

- Multi-host and groups, jump / proxy / ProxyCommand, port forwarding, OTP, reconnect; file transfer (SFTP, resume, dual pane, sudo, directory sync).
- Host health check, config drift, change snapshots, listening ports, processes, services, logs (tail / multi-host merge / history search), connectivity probe, disk analysis.
- Databases: MySQL / PostgreSQL / SQLite / Redis / MongoDB queries, structure, scripts, backup and restore, slow logs.
- Containers and K8s: local/remote Docker, Compose, Kubernetes.
- Scheduled inspection, watchdog, certificate checks, baseline compliance, deployment review, webhook alerts, one-click AI troubleshooting.
- Subagents: run parallel investigation / collection in the background while the main conversation continues; inspect each one, stop one or all.

### Platform and security

- Bottom toolbar: `+` → workspace → Agent → model → usage; hover the four usage metrics (tok/s / cache rate / total / context) for details.
- App lock, secret vault, command rules, dangerous-command confirmation, confirmation timeout default (deny or allow on timeout), AI review, dry-run mode, time-limited sudo elevation, audit trail, terminal recording and session logs.
- **Floating ball**: left click opens a mini quick-input bar for sending a message directly; hover shows session step / approvals / watchdog / transfers / host stats and update info; supports ball size, edge auto-hide delay, and right-click actions for new session / terminal / screenshot / host connection.
- Mobile (LAN) read-only session view and approval handling.

### Feature guide

Each area has its own page with usage details and caveats (Chinese and English):

| Topic | What's inside |
| --- | --- |
| [AI chat & execution](guide/en/ai-chat.md) | Approval cards, execution plans with progress, rollback, run log, automatic session titles & title-bar branch switching, context & manual compaction, voice input & voice commands, image preview, Skills / MCP / memory base, usage details |
| [External clients (Claude Code / Codex)](guide/en/external-clients.md) | Live external sessions & timelines, composer reuse and prompt assembly, native-protocol model / thinking-level / permission switching, quota and usage display, interaction cards, settings and limits |
| [Projects, project memory and progress](guide/en/projects.md) | Projects panel, root / related folders, drag grouping, pinning & archiving, project memory, automatic progress and history search |
| [System screenshot, annotation and pinning](guide/en/screenshot.md) | Region / active window / fullscreen / all displays stitched, delayed capture, annotation tools, OCR, export, pinned snapshots, image preview and local images |
| [Agents & subagents](guide/en/agents.md) | Built-in Development / Ops roles, custom and imported agents, background subagents, stop one or all, thinking depth |
| [Terminal](guide/en/terminal.md) | Local & SSH, panel collapse & shortcut, split & broadcast, search, quick commands, compose bar, highlight alerts, command marks, instant replay |
| [Hosts & connections](guide/en/hosts.md) | Hosts & groups, imports, keys & credentials, jump / proxy / ProxyCommand, port forwarding, OTP, reconnect |
| [Files & transfer](guide/en/files.md) | Explorer, SFTP upload/download, resume, dual pane, sudo mode, external editor, directory sync |
| [Git](guide/en/git.md) | Changes & diffs, stage & commit, branches / merge / rebase / stash, blame, AI commit messages |
| [Database](guide/en/database.md) | MySQL / PostgreSQL / SQLite / Redis / MongoDB queries, structure, scripts, exports, backups & restores, slow logs |
| [Containers & K8s](guide/en/containers.md) | Local & remote Docker, Compose, Kubernetes |
| [Ops & troubleshooting](guide/en/ops.md) | Host checkup, config drift, logs, ports / processes / services, disk, connectivity, deploy review, batch execution |
| [Automation & inspections](guide/en/automation.md) | Scheduled inspections, watchdog, certificate checks, baseline compliance, chat-bot alerts, quick commands, runbooks |
| [Security & settings](guide/en/security.md) | App lock, secret vault, approval rules, dangerous commands, confirmation timeout default, AI review, dry run, audit, data & updates, mobile access |

## Install

Download the installer for your platform from [Releases](https://github.com/whoiam2007s/LingShell/releases).

- **Windows**: `LingShell-<version>-win-x64.exe` (NSIS, currently unsigned; SmartScreen will warn).
- **Linux**: `LingShell-<version>-linux-x86_64.AppImage` (built and verified by CI on every release; `chmod +x` before running).
- **macOS (experimental)**: not part of official releases. CI builds a DMG on every run — download the `macos-dmg` artifact from the latest successful `macOS 打包验证` job in the [CI runs](https://github.com/whoiam2007s/LingShell/actions/workflows/ci.yml) (kept 30 days).
  Unsigned and not notarized: right-click → Open on first launch, or allow it in System Settings → Privacy & Security. **Auto-update does not work on macOS** (unsigned apps cannot use Squirrel.Mac), so upgrades require a manual re-download. Feedback welcome.
- On first launch, add your own API key in Settings → Model. Without a key, no model request is made.

> Installers are currently unsigned. Verify the SHA256 published with each release; enterprises should build and sign their own.

## Security model

- **Local-first**: application data lives in `~/.lingshell`; browser data and OS-keychain material stay in your user profile. Nothing is uploaded to a LingShell server.
- **No silent execution**: sessions use one of four execution modes, defaulting to "Confirm each" (every write asks). "Confirm once" remembers by tool + scope, "Trust" allows writes inside the working directory (each outside directory is asked once), and "Dry run" only investigates. Writes on production hosts and dangerous commands always ask, whatever the mode.
- **Roles only shape behavior**: an Agent (Development / Ops / custom) changes the system prompt, working habits and examples; tool permissions are always governed by the execution mode, host authorization and dangerous-command rules. Subagents inherit the parent session's role, and you can stop one or all at any time.
- **No plaintext secrets**: API keys, host passwords/private keys, and vault values are encrypted with the OS keychain; outbound AI data can be redacted.
- **Auditable**: execution records, approvals, rollbacks, and file changes are traceable; session reports can be exported.
- **No telemetry by default**: no usage data is collected. Third-party services you configure (model providers, webhooks, MCP) are your choice.

Report vulnerabilities privately per [SECURITY.md](SECURITY.md); do not open a public issue.

## Development

Requirements: Node.js ≥ 22, pnpm 9, Git. On Windows, Git for Windows (Git Bash) is required for local terminals. Building node-pty may require VS Build Tools; packaged builds use its prebuilt binaries.

```bash
pnpm install
pnpm dev        # UI dev server + Electron
pnpm test:ci    # unit / integration tests (same as CI; pnpm test also runs *.real.test.ts against real Git Bash / SSH / Docker)
pnpm typecheck
pnpm lint
pnpm check:structure   # directory boundaries, IPC protocol consistency, import-cycle checks
pnpm dist:win   # Windows installer (release/ at the repo root)
pnpm dist:linux # Linux AppImage
pnpm dist:mac   # macOS DMG (run on macOS)
```

Layout:

```
apps/
  desktop/        Electron main + preload + IPC wiring
  ui/             React UI (Vite)
packages/
  shared/         client contract, events, pure logic and types
  terminal-core/  local/SSH terminals, command capture, locking
  dsh-controller/ DeepSeek Harness session and tool integration
  auth-registry/  authorization and dangerous-command detection
  config/         settings / hosts / sessions / layout persistence
  platform/       paths and logging
cli/              external agent scripts for the local API
docs/             design, migration, and feature documentation
scripts/          repo checks (structure, i18n)
```

The main process, the shared protocol, and the UI's IPC implementation are split by the same domains (terminal, ai, ops, files, git, db, integrations, mobile, app); other directories may only import a directory through its `index.ts`. Where new code goes and the four places to touch when adding an IPC channel are described in [CONTRIBUTING.md › 代码结构](CONTRIBUTING.md#代码结构).

## Status and edition boundary

- This repository is the **community edition**: single-user, local-first, full security features, free forever under Apache-2.0.
- Team collaboration and central governance (shared credentials, central policy/approval, centralized audit, SSO/RBAC, relay, private deployment, etc.) will be offered as separate commercial Team / Enterprise editions. See [COMMERCIAL.md](COMMERCIAL.md).
- Commitment: **we will not move existing single-user features behind a paywall, and security fixes remain free.**

## Sponsorship

If LingShell is useful to you, you can [sponsor the project](SPONSORS.md) (WeChat Pay / Alipay). Sponsorship covers development time and test machines, and **never affects feature availability** — the community edition stays complete and free.

## Contributing

Issues, docs, tests, and PRs are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). First-time contributors must agree to the [CLA](CLA.md).

## License and trademark

- Code: [Apache License 2.0](LICENSE).
- Name and logo: [TRADEMARK.md](TRADEMARK.md).
- Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Privacy: [PRIVACY.md](PRIVACY.md).

LingShell and its logo are project trademarks; modified distributions may not use them without permission or imply official endorsement.

## Contact

- Maintainer: BigZ
- Email: whoiam2007s@163.com
- Please report security issues privately per [SECURITY.md](SECURITY.md).
