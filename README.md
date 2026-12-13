<p align="center">
  <img src="assets/icon.svg" width="80" height="80" alt="Harbor icon">
</p>

<h1 align="center">Harbor</h1>

<p align="center"><em>an ode to personal software.</em></p>

<p align="center">
  a local desktop home for coding agents.&nbsp;<br>
  your folders, your tools, your small corner of the computer.
</p>

<p align="center">
  <a href="#install">install</a> ·
  <a href="#get-started">get started</a> ·
  <a href="docs/getting-started.md">the guide</a> ·
  <a href="#reference">reference</a>
</p>

---

there is a particular joy in making a tool for yourself. a little script that gives you an afternoon back. a place to keep the things you care about. an app that fits the way your mind works.

some software is worth making even if only one person ever uses it.

Harbor is built in that spirit: a place to work with coding agents, follow an idea, and shape it into something you can use. it brings conversations, local folders, terminals, and code review into one desktop app, with care for the small details you live with every day.

<p align="center">
  <img src="docs/images/home-sf-light-day-workspace-projects.png" width="49%" alt="Harbor in light mode with a mix of coding agents and the San Francisco skyline during the day">
  <img src="docs/images/home-sf-dark-night-workspace-projects.png" width="49%" alt="Harbor in dark mode with a mix of coding agents and the San Francisco skyline at night">
</p>

## a place for your work

- **start where you are.** open a local folder, work in a Git worktree, or begin a freeform conversation without choosing a workspace.
- **bring your agents.** use OpenAI Codex, Claude Code, Grok Build, OpenCode, and Google Antigravity through the Agent Client Protocol.
- **follow the thread.** move between the main conversation and its workers, review changes, and keep a terminal beside the work. pull a tab into its own window when you want more room.
- **come back to it.** conversations and archives stay on your machine. reconnect a session or restore an archived worktree when you need it again.

## install

Harbor runs on Apple silicon Macs with macOS 12 or later. Download the latest stable DMG from [GitHub Releases](https://github.com/chroline/harbor/releases/latest), open it, and drag Harbor into Applications. Open Harbor from Applications, then install and authenticate your preferred agent separately. Harbor bundles Worktrunk for worktree management; no separate Worktrunk installation is required. Release builds are signed with Developer ID and notarized by Apple.

To try a development build, look for a Harbor pre-release in [GitHub Releases](https://github.com/chroline/harbor/releases). Look for the **NIGHTLY** badge on its icon. It keeps its own settings and sessions. To keep both builds, put the preview in a separate folder because both are named **Harbor.app**.

To build from source instead, install Node 22+, Rust, and the Xcode command-line tools, then run from the project folder:

```sh
npm ci
npm run desktop:build
open src-tauri/target/release/bundle/macos/Harbor.app
```

The local build uses a development signing certificate. See [development](docs/development.md) for signing details and folder permissions.

## get started

to run Harbor with a development server, install Node 22+, Rust, and the Xcode command-line tools, then run from the project folder:

```sh
npm ci
npm run desktop
```

install and authenticate your preferred agent separately, then configure its executable in settings. choose a folder, or leave the workspace empty, and start a conversation.

the [setup guide](docs/getting-started.md) covers your first conversation; [provider compatibility](docs/providers.md) records tested versions and capabilities.

## reference

| read | for |
| --- | --- |
| [using Harbor](docs/getting-started.md) | setup, workspaces, worker conversations, windows, and shortcuts |
| [development](docs/development.md) | builds, local signing, visual feedback, tests, and verification limits |
| [providers](docs/providers.md) | adapters, model discovery, native handoff, and compatibility |
| [storage and recovery](docs/recovery.md) | local data, session reconnection, archives, and restoration |
| [project orchestrators](docs/project-orchestrators.md) | ongoing project conversations, context libraries, and Harbor-owned agent chats |
| [architecture](docs/architecture.md) | execution, persistence, protocols, and extension points |
| [interface](docs/interface.md) | native surfaces, artwork provenance, and Fluid Functionalism |
| [worker verification](docs/subagent-verification.md) | live acceptance records and provider-specific evidence |

---

<p align="center"><em>for the things only you would think to make.</em></p>
