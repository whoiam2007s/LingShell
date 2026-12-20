# Agents and subagents

Since 0.2.0, the *way* the AI works is a role: built-in **Development (default)** and **Ops** agents, switchable per session. Heavy parallel work can be handed to **subagents** that run in the background while the main conversation continues.

![Agents settings: dev and ops roles](../assets/agents.png)

## What you get

- **Two built-in roles**: Development (default) works like an engineer — reads and changes code, runs tests / builds, checks lint and type errors; Ops works like an on-call engineer — read-only investigation first, impact and rollback before any change, writes on production always ask.
- **Switch anytime**: the Agent button in the bottom bar, or `@` in the composer. A switch affects later turns; the session keeps its binding.
- **Write your own**: Settings → Agents, with name / description / version / body. Global, or only for one project.
- **Import from third parties**: scan and import agents from Claude Code, Codex, and similar directories; duplicates are greyed out.
- **Background subagents**: the AI splits a single well-scoped task ("inspect this module", "scan these hosts", "run this test set") into a subagent with `spawn_subagent`; the main chat stays responsive. The result comes back to the conversation automatically.
- **Visible progress**: the title-bar "Subagent N" dropdown shows each subagent's status, latest step, and execution trail (which tool it called, what it wrote).
- **Stoppable**: every running subagent has a stop button; the dropdown header shows "In progress: N subagents · M background tasks" with **Stop all**. When the session is idle, a line above the composer shows "N task(s) running (it will continue automatically…)" plus a stop entry.
- **Plan progress bar**: after the AI proposes a plan with ≥3 steps and you approve it, a bar appears above the composer with step 1 active; done steps go blue→purple, the active one purple→magenta with particles, pending steps are dark grey with a diagonal sweep. Turn it off under Settings → General → Appearance → UI effects.
- **Thinking depth**: every model offers off / low / medium / high; set a default per profile and override per session. "Off" sends no thinking parameter at all. High / medium / low levels show different speeds and densities of current and leaking arcs around the model slider; turn them off under Settings → General → Appearance → UI effects.

## How to use

1. Check the Agent in the bottom bar (Development by default) and switch if needed.
2. Describe the task; for parallel work, just say "spawn two subagents, one for A and one for B".
3. A "Subagent N" badge appears in the title bar; open it to see what each one is doing.
4. Stop one with the square button on its row, or all with "Stop all".
5. To edit or create roles: Agent dropdown → "Manage Agents…", or Settings → Agents.

## Notes

- A role changes the system prompt, working habits and examples; it **never changes permissions**. Execution mode, host authorization, and dangerous-command rules remain the safety boundary.
- Subagents inherit the parent's role, model, working directory, and execution mode; they cannot talk to you, delete things, or spawn further subagents.
- Background subagents time out after 600 seconds by default (configurable) and at most 3 run at once.
- A manually stopped subagent is recorded as "Stopped" (not failed), and the main agent is notified. The main Stop button also stops this session's subagents and background commands.
- Role edits affect later turns; start a new session to pick them up immediately.

## Related

- [AI chat & execution](ai-chat.md) · [Security & settings](security.md) · [Terminal](terminal.md) · [Ops & troubleshooting](ops.md)
