<p align="center">
  <img src="assets/icon.svg" width="80" height="80" alt="Harbor icon">
</p>

<h1 align="center">Harbor</h1>

<p align="center"><em>a quiet craft for personal software.</em></p>

<p align="center">
  a native macOS desk for coding agents.&nbsp;<br>
  your repositories, your shells, your corner of the machine.
</p>

<p align="center">
  <a href="#install">install</a> ·
  <a href="#develop">develop</a> ·
  <a href="docs/getting-started.md">guide</a> ·
  <a href="#reference">reference</a>
</p>

---

<p align="center">
  <img src="docs/images/home-light.png" width="100%" alt="Harbor home in light mode showing the composer, live activity cards, floating sidebar with five coding agents, and the daytime San Francisco skyline">
</p>

## built for how you actually work

- **see what needs you at a glance.** home pairs a quick task composer with live cards for conversations waiting on your input, agents currently working, recent completions, and recent folders — set over a woven-light skyline of San Francisco, Los Angeles, or New York City that shifts with the hour and theme.
- **work with the agents you already use.** connect OpenAI Codex, Claude Code, Grok Build, OpenCode, and Google Antigravity over the Agent Client Protocol. Harbor reuses each CLI's existing sign-in, discovers models, reasoning levels, modes, and `/` or `$` commands live, and stays out of your credentials.
- **start anywhere, isolate when it matters.** kick off a freeform chat with no folder attached, point an agent at any local directory, or spin up an isolated Git worktree through Harbor's bundled Worktrunk helper — no separate Worktrunk setup needed.
- **stay in flow while an agent works.** review plans in a dedicated sheet, answer inline agent questions, queue or steer follow-up prompts mid-turn, open login-shell tabs (`⌘t`), or pull any tab out into its own standalone macOS window.
- **keep code review and status right beside the chat.** open the right-hand sidebar for unified or split diffs, GitHub pull request checks and merge status, active subagents, and background processes.
- **step away without losing the thread.** transcripts, drafts, and archives live locally on your Mac in SQLite. closing the window keeps running agents tucked into the menu bar, and archiving a worktree snapshots Git state along with uncommitted, untracked, and ignored files so you can bring it back later.
- **run long-lived projects with a lead and worker team.** enable projects in settings (`⌘,`) under feature flags for ongoing work that spans days and pull requests — a project lead delegates assignments to Harbor-owned worker tabs across any of the five agents, shares an editable markdown context library in the **Context** sidebar, and tracks every worker's live status, plan steps, and open pull requests in **Tasks** (see [project orchestrators](docs/project-orchestrators.md)).

<p align="center">
  <img src="docs/images/chat-light.png" width="49%" alt="Harbor conversation in light mode with tool summaries, formatted output, and the right-hand Changes sidebar showing syntax-highlighted diffs">
  <img src="docs/images/project-tasks-light.png" width="49%" alt="Harbor project conversation in light mode with worker tabs and the right-hand Tasks sidebar showing active plans, approvals, and open pull requests">
</p>

## install

Harbor runs on Apple silicon Macs with macOS 12 or later. grab the latest stable DMG from [GitHub Releases](https://github.com/chroline/harbor/releases/latest), drag **Harbor.app** into Applications, and launch it. release builds are signed with Developer ID and notarized by Apple, and Worktrunk comes bundled inside the app. install and sign in to whichever coding agents you want separately — Harbor detects them automatically and lets you tweak executables or arguments anytime in settings (`⌘,`).

want to test upcoming changes? download a pre-release build from [GitHub Releases](https://github.com/chroline/harbor/releases). preview builds wear a purple wave on their icon and keep their own settings and session store. since both builds are named **Harbor.app**, drop the preview in a separate folder if you want to keep both installed side by side.

if you would rather compile locally, install Node 22+, Rust, and the Xcode command-line tools, then run:

```sh
npm ci
npm run desktop:build
open src-tauri/target/release/bundle/macos/Harbor.app
```

local builds automatically sign with a reusable development certificate so macOS folder approvals carry across rebuilds. see [development](docs/development.md) for signing details.

## develop

to run Harbor in development mode with live reload, make sure Node 22+, Rust, and the Xcode command-line tools are installed, then start the desktop app from the repository root:

```sh
npm ci
npm run desktop
```

once it opens, open settings (`⌘,`) to check your agent connections, pick a workspace or leave it blank for a freeform chat, and start typing.

the [setup guide](docs/getting-started.md) walks through workspaces, shortcuts, terminals, and detached windows; [provider compatibility](docs/providers.md) tracks tested adapter versions and capabilities.

## reference

| doc | covers |
| --- | --- |
| [getting started](docs/getting-started.md) | first-run setup, workspaces, worker tabs, standalone windows, and keyboard shortcuts |
| [development](docs/development.md) | local builds, signing certificates, visual feedback tools, and test suites |
| [providers](docs/providers.md) | supported agents, model and mode discovery, plan mode, and tested compatibility |
| [adapters](docs/adapters.md) | provider adapter contracts and how to register a new integration |
| [storage and recovery](docs/recovery.md) | local SQLite storage, session reconnection, worktree snapshots, and restoration |
| [project orchestrators](docs/project-orchestrators.md) | long-running project leads, markdown context libraries, and project worker teams |
| [architecture](docs/architecture.md) | Rust runtime services, ACP transport, persistence, and frontend state |
| [interface](docs/interface.md) | native macOS vibrancy, woven-light skylines, artwork provenance, and Fluid Functionalism |
| [worker verification](docs/subagent-verification.md) | live multi-agent acceptance records and provider-specific notes |

---

<p align="center"><em>made for the tools you wish existed.</em></p>
