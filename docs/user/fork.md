# Fork features

This fork (`nickleuze/t3code`, branch `nick/patches`) adds the features below to T3 Code. The other
pages in this folder describe upstream T3 Code; where a feature here changes something they
describe, this page wins. Fork documentation lives only on this page, so upstream's rewrites of
the other pages never conflict with the fork.

## Thread sorting

- **Sort threads** (web and desktop): beside Search in the sidebar, order Active by **Last
  activity**, **Last message**, or **Created**, or choose **Last returned** for the default. Each
  mode remembers its own choice. For drag ordering within Active, turn the Working section off and
  choose **Manual**.
- **Settings → General → Sort by activity**: with the Working section off, orders the inbox by your
  latest message or a finished turn.

## Task board

The task board shows every thread in a panel for its status: Needs you, Working, Failed, Waiting,
Done, Snoozed, and Settled. Open it with the board button at the bottom of the sidebar or **Open
task board** in the command palette. Click a card to open its thread; right-click it for the
sidebar's thread menu.

- **Arrange**: drag a panel by its header onto the side of another to move it, or onto its top or
  bottom half to stack both in one column. Drag the line between stacked panels or a column's right
  edge to resize; double-click it or press `Enter` on it to reset. Collapse a panel from its header.
- **Keyboard**: focus anything in a panel and press `Alt` with an arrow key: up and down reorder a
  stack, left and right move the panel to its own column or past the next one, and `Shift` stacks
  it under the next column.
- The arrangement is saved in this browser.

## Project folders

- **New project location**: **Settings → Threads → New projects → New project location** sets where
  New project creates repositories (empty uses T3 home's projects folder). **Add project starts
  in** sets the folder browser's starting location. Both belong to each environment, including when
  you connect remotely.
- **Moved or renamed folders**: point the project at its new location instead of adding it again,
  so its threads stay with it: **Change folder** next to the checkout in **Settings → Projects**,
  the project's right-click menu in the sidebar, or **Change project folder** in the command
  palette. The folder browser starts next to the old folder, and a path such as `../new-name` is
  read relative to it.
- **Areas**: when a host has the `projects` command installed (`~/.local/bin/projects`) and Areas in
  `~/Projects/<area>/AREA.md`, New project also shows an **Area** list. Choosing an Area creates the
  project in `~/Projects/<area>/<name>` with README, AGENTS, STATUS, TASKS and a Git repository.
  Agents reach the same projects and their tasks through the `t3_area_*` tools; they can create,
  update and archive projects but never create Areas.

## GitHub account per project

- **New Project** offers **GitHub account**: one of the GitHub CLI accounts signed in on the
  project's environment. With **Create private repository on GitHub**, **GitHub repository owner**
  picks that account or an organization visible to it.
- To change it later, select the project in **Settings → Projects** or **Settings → Source control
  & issues** and choose **GitHub account**. **Use environment account** follows the environment's
  sign-in again.
- On `github.com`, the project's pull requests and issues then use that signed-in `gh` account
  instead of the environment's account or token. Git push and pull still use the repository's Git
  credentials. When two projects share a repository, the one that chose an account reads it.
- **Publish Repository** on GitHub.com can publish under an organization: choose it under **GitHub
  repository owner** or enter its `owner/repo` path in **Repository**.

## Tools

**Settings → Tools** manages the skills and MCP servers T3 Code gives its agents. It edits the
settings that [MCP servers and skills](tools.md) describes. Pick an environment and, optionally,
a project in the sentence at the top. Each change saves to that environment only.

- **Skills**: switch a skill off for the environment, or off or on for one project. **Reset**
  makes a project follow the environment again. Skills in folders that link elsewhere show a link
  mark with the real folder, and search also finds skills by that folder. A skill that is off can
  still reach agents that have no way to hide one skill. The row
  names them.
- **MCP servers**: add a server by pasting its JSON from the vendor's docs or by filling in the
  form. Values in env vars and headers are secret by default and go to the environment's secret
  store. At project scope, add a server only for that project, or switch an environment server
  off or on there. Pi and Muse Code don't get these servers yet.
- **Agents**: lists the subagent files Claude (`.claude/agents`), Codex (`.codex/agents`) and Pi's
  pi-subagents extension (`.pi/agents`, `.agents`) read, globally and for the selected project.
  It is read-only. Custom config folders set per provider instance aren't listed.

To keep a tool to certain projects, add it on the environment, switch it off there, and switch it
on in each project that needs it. A server or skill an agent loads from its own config, such as
`~/.claude.json` or `~/.codex/config.toml`, is outside T3 Code and still loads everywhere.

## Suggested next prompt

- **Settings → Labs → Suggestion source**: choose **Native only** (Claude and Codex native cached
  suggestions), **Native + fallback model** (native for Claude and Codex, selected model for
  Antigravity and other providers), or **Always use model** (use the selected model for every
  provider instead of native suggestions).
- **Use a separate suggestion model**: pick a dedicated model in **Settings → Labs** (or under
  **Settings → Providers → Model APIs**) so next-prompt predictions run directly against a fast
  model API such as OpenCode Go, OpenRouter, or local Ollama. When off, uses the default text
  generation model.

## Updates

- Fork releases come from this repository and update through the app's built-in updater. The update
  notes list every upstream release since the installed one.
- **Update everything** on the MacBook also updates connected machines that run an older fork build,
  including one on the same upstream version.
