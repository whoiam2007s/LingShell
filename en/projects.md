# Projects, project memory and progress

A project is a management unit that groups sessions working on the same thing — not a working directory. It records a name, a root folder (the default folder for new sessions) and optional related folders (for display and opening). Sessions in a project still work in their own working folders; the only things shared automatically are **project memory** and **automatic progress notes**.

![Project overview: folders, sessions and shared progress notes](../assets/projects.png)

## Projects and sessions

- Click **Projects** in the left activity bar to open the projects panel; **New** at the top creates a project with a name, root folder and related folders.
- Projects can be expanded / collapsed, pinned, archived, edited and deleted. Deleting a project only moves its sessions back to **Ungrouped**; sessions and history are kept.
- The **Archived**, **Ungrouped** and **Archived sessions** groups are collapsed by default; click a group title to expand / collapse it, and the state is remembered (each project's own expanded / collapsed state is remembered too).
- **Archive a session**: session row **⋯ → Archive / Unarchive**. Archiving only moves the session into the **Archived sessions** group (still expandable and searchable); it deletes no chat history and does not affect project progress or project memory. Unarchiving restores it to the normal list.
- **Bulk management**: the bulk-manage button at the top of the panel enters selection mode; pick multiple sessions to archive / unarchive / delete them together. The active session is never included in bulk delete. Deleting sessions (single or bulk) permanently deletes their chat histories, but project progress and project memory are not affected.
- **New session** inside a project uses that project's root folder by default; sessions created outside projects are ungrouped. A session can still change its own working folder independently of the project folders.
- Use **⋯ → Move to project…** on a session row, or drag it to another project / **Ungrouped**: only the membership changes, never the working folder. Sessions can be reordered within a group by dragging.
- The project overview shows the root / related folders (unavailable ones are marked), session count, memory card count, recent progress and the project rules file.
- The search box at the top filters projects and sessions by project name or session title (chat content and commands are not searched).

## Project memory

- Memory cards support the **Project** scope: cards created manually or suggested by the AI in a project session land in the current project.
- Every session in that project sees them (even with different working folders); sessions in other projects never do.
- The memory base sidebar groups by **Global / Project / Group / Host** and can filter by project.
- Global and local cards are always injected; project cards only in sessions of that project; once the AI works on a host, that host's and its group's cards are added too.

## Automatic progress

- After each successful turn, `user question + final assistant answer` is summarized into a progress entry under `~/.lingshell/config/projects/<project-id>/progress/`:
  - `INDEX.md`: short index injected into context;
  - `BY_BRANCH.md`: index by branch;
  - `<session-id>.md`: full detail;
  - `entries.json`: structured records.
- New sessions and every following request include the current project's `INDEX.md` short index and tell the model to `read_file` detail files on demand; ungrouped sessions neither read nor write project progress.
- The project overview's **Recent progress** lists recent entries for the project; click one to expand details inline (time, session name, branch, detail file, user question, assistant answer), one at a time; click again to collapse.

## Notes

- Project memory and progress belong only to their project: moving a session to another project stops injecting the old project's cards and progress and starts injecting the new project's.
- Progress records only conversation conclusions — no tool calls, command output or reasoning; old entries are pruned past the limit.

## Related

- [AI chat & execution](ai-chat.md) · [System screenshot, annotation and pinning](screenshot.md) · [Git](git.md) · [Security & settings](security.md)
