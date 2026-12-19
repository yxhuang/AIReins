# Changelog

## Unreleased

### Added

- The new-session address bar searches directories by name and opens pasted paths when focus moves away. Hosts can opt into Kimi directory suggestions for the first message, regardless of the selected agent. The composer shows alternatives and the original directory, and asks for confirmation before sending to an automatically selected directory.

### Fixed

- Antigravity multiple-choice questions now appear as answerable cards, including multi-select and free-text answers. Previously AIReins cancelled them silently and the agent saw "User Skipped".
- Kimi multi-select questions whose options contain commas, and questions containing line breaks, are no longer cancelled silently.
- Codex questions sent through `request_user_input_async` now appear as cards, asynchronous Codex messages are displayed, and MCP tool approvals and MCP forms can be answered instead of leaving the turn waiting.
- Stopping a turn while Claude, Kimi or Codex is asking a question closes the card, so the session accepts new messages again.
- When an agent sends a question or request that AIReins cannot show, the conversation now says so instead of skipping it silently.

## 0.6.0 (2026-11-22)

### Added

- Google Antigravity joins Claude Code, Codex and Kimi Code through its official `agy acp` interface, with account-provided models and effort levels (including dynamic option updates when switching models), streamed replies, tool approvals, attachments, context usage, slash commands, concurrent prompts, background tool/subagent keepalive with reactive wakeup, and native session resume (`agy --conversation <id>`). Sessions created in AIReins retain their history and verify local brain transcripts on crash/restart recovery; importing external Antigravity history and permanently deleting its native sessions are not supported yet.
- A built-in four-provider AI usage panel natively displays subscription quotas, reset windows, elapsed-time pace marks and reset notices for Claude, Antigravity, Codex and Kimi in Node and React, with per-provider and parallel "Refresh all" actions, inline provider toggles, optional Antigravity AI credits lookup (off by default; queries `/usage` and `/credits` on demand without background polling), and masked Kimi API key (`0600`) and proxy settings.
- Multi-provider quota reset announcements replace the Codex-only Tibo modal with an opt-in four-provider AIHOT feed (Codex, Antigravity, Claude and Grok Bot) rendered in a compact expandable strip at the bottom of the Usage panel with provider icons, unread dot badge and cross-tab synchronized acknowledgement.
- Antigravity Orchestrator inner-loop planning/execution phases (showing observed planner/executor models such as `Neon · Planning` and `Hydrogen · Executing`) and Swarm worker nodes with model-family colors appear alongside native sub-agents and `delegate` runs in the dispatch tree.
- Per-turn duration tracking displays elapsed time on the last visible item of each turn (live while running, with hover details for start/end timestamps and Claude API duration), paired accurately across concurrent Antigravity prompts and queued Kimi turns.
- Settings → Host adds a Remote terminal toggle that updates `remote.json` immediately from local or allowlisted remote sessions without restarting; turning it off disconnects remote terminal WebSockets while keeping local connections and PTYs running.
- New-session and conversation composers share an input history. Press `↑` / `↓` on the first line to cycle through up to 100 deduplicated submissions and return to your draft. The history survives page refreshes and resets when AIReins exits or restarts.
- Projects can opt into automatic Muse dispatches. On desktop, Muse opens in its own browser window, and the dispatch panel tracks runs started with `delegate antigravity`.

### Changed

- The new conversation form opens with Antigravity selected. Antigravity’s Gemini-style blue-purple star sits between Claude and Codex.
- AIReins no longer requires the external Python/`uv` `ai-usage` companion service or an extension-page iframe for subscription usage; legacy `pages/ai-usage` manifests are skipped automatically while existing files are preserved, and `install.sh --with-ai-usage` now prints a migration notice.
- New Claude sessions resolve their default reasoning effort from the selected model's `modelSettings`.
- Dispatch topology, history rows and detail views share the warm-paper / dark-gray token system and agent identity colors, with status dots on narrow panels and status pills on wide panels.
- Graceful power-off releases idle workers and flushes transcripts and the session registry before scheduling shutdown, and active cross-process dispatches and sub-agents block premature idle release and count toward shutdown, restart and Windows tray exit busy checks.
- The file list defaults to newest modification time first, with folders grouped above files.

### Fixed

- Opening Settings with a large conversation history no longer scans every transcript once per attachment directory, which could block the pre-restart session check past its request timeout; a failed pre-restart check now says that no restart request was sent.
- Antigravity background metadata probes wait up to 45 seconds for `session/new` and retain the last successful options if a later probe fails; Antigravity usage parsing supports `command.data` responses.
- Completed, failed or cancelled Antigravity tool IDs filter late updates for 10 minutes, and expired native sub-agent entries retain a 15-minute attribution window without keeping the session stuck in running state.
- Opening a local file keeps the session and directory from the original click, even if the file is still being checked when you switch sessions. The preview appears in its own tab without taking over the current view. A dismissible notice shows progress and clears when the default app takes over.

## 0.5.0 (2026-11-09)

### Added

- Image previews in the file panel get previous/next buttons and a position counter for the other images in the same folder (natural name order, so slide2 comes before slide10). The buttons fade in when the pointer is over the image. The mouse wheel also switches images; a tall image scrolls to its end first.

### Changed

- Clicking a folder link in a conversation opens that folder in the side file panel instead of failing with "only regular files are supported".
- Clicking a file in a conversation or in the file panel opens it with the system default app when the page cannot preview it (Office, binary, over 32 MiB) and you are on the local machine, instead of leaving an empty side panel. Only documents, media and archives are opened this way, checked against the file's real path so a renamed link cannot slip through. Executables, installers, shortcuts, scripts and macro-enabled Office files are never opened by a click, since that would run them; they stay in the file panel, where Open with default app remains in the menu.

### Fixed

- Manually ordered conversations keep their position when they are released after being idle, when AIReins restarts, or when their process exits. New messages, turns and setting changes still return them to automatic order.
- The CI smoke test waits for the background CLI version probe instead of failing on slow runners.

## 0.4.0 (2026-11-05)

### Added

- Drag a conversation within its directory in the sidebar to change its position; new activity returns it to the automatic order. The row menu offers Move up and Move down.
- Drag a conversation onto another directory to continue it there. Claude and Codex keep their native records in place and start using the new directory on the next message; Kimi's session state is updated to the new directory. Conversation history shows the new directory.

### Changed

- Markdown tables fill the message width and wrap long cell contents, including paths. Code blocks keep horizontal scrolling.
- Mobile dark-mode toolbars use clearer button surfaces and adjusted spacing.
- Long streaming responses use plain text while generating and render the full Markdown when complete, reducing work during large replies.

### Fixed

- Pending messages, approvals and questions recover after send errors or disconnections without silently resending or overwriting newer drafts. Unconfirmed inputs remain available for review, including image-only messages.
- History, file, terminal and dispatch views offer local retry controls after loading failures. Dialogs keep keyboard focus inside and return it to the opener when closed.
- New Claude conversations offer plugin, MCP and settings panels from the slash menu before the first message. Opening a panel prepares the conversation and preserves unsent text and attachments.
- New-conversation command panels fit the available height and scroll within short windows.
- The slash menu in a conversation and the command list on the new-session page now open in the same panel style above the input box, with matching rows, section headers and selection highlight.
- Unconfirmed-message notices wait five seconds before appearing in a centered floating card, avoiding flashes during normal sends while preserving message recovery.

## 0.3.0 (2026-10-27)

### Added

- Click the context usage ring to request native context compaction for Claude, Codex or Kimi. The menu preserves message drafts, prevents repeated submissions, and shows acceptance or retryable errors.
- File and folder context menus offer an `@` reference action. Both these menus and the file preview toolbar can insert references into a new conversation's first message, preserving the draft and cursor position. Folder references insert a path hint for the agent to read as needed.

### Changed

- Opening a file from a directory keeps the directory tab and opens the file in its own tab. The main toolbar stays visible across conversation, file and terminal tabs, with tabs replacing the title and page actions below.
- File and terminal tabs can be reordered together and moved between the main and right panes. Drops work throughout each pane, including HTML/PDF previews, while terminal processes and file drafts are preserved.
- Opening a new conversation preserves the desktop side panel and inherits the current project directory. File browsing stays independent until the panel is opened or refreshed.
- Context usage and compaction messages use shorter English and Simplified Chinese wording.
- Replay caches use a shared byte budget and release inactive history; startup recovery scans modern Claude transcripts once and migrates legacy updates only when found.
- The update button installs deployment, startup and dependency changes automatically, offers installation retries after a failed update, and shows when Windows tray files need to be reopened. Installation preserves the running backend and existing optional setup.
- Windows cold starts show a local loading window while the backend starts. Opening an already running instance skips the WSL launch command.
- Windows shortcuts use an installer-built launcher to forward requests to a running tray without starting PowerShell. Cold starts load the precompiled tray types; upgrades keep recoverable entry-file backups.
- Page initialization loads independent requests in parallel and restores the active conversation without waiting for project ordering or extension pages. CLI metadata probes run in the background even on the first launch; connected pages refresh when probing finishes.

### Fixed

- Failed Codex commands restore the original conversation draft after switching sessions, and delayed `/new` results no longer change the active conversation.
- Removing an image attachment or leaving its composer cancels follow-up preview creation and uploads after image preprocessing.
- Saving one file no longer blocks opening or editing other file tabs; save results stay with the original tab.
- Transcript write failures isolate the affected session instead of crashing the backend; synchronous failures do not advance event sequence numbers or broadcast unsaved events.
- Mobile list pages no longer show misplaced workspace controls, and conversation spacing and history Back behavior are preserved with the shared header. Switching to a main tab or pressing Alt+0 restores a maximized terminal so the selected content is visible.
- Large WebSocket replays fall back to snapshots before filling the send buffer, preventing repeated disconnects during recovery.
- Failed snapshots apply contiguous live events and expose a retry action without discarding the current conversation.
- Frontend-only update failures retain a build task that can be retried offline without repeating the pull or installation.
- CSV and TSV source editing skips hidden table parsing, and server metadata reports the package version.
- Codex workers and configuration probes can use a machine-local `codexProxyUrl` preference even when AIReins starts without proxy variables. The endpoint stays configured while the proxy is offline, so later connections can recover when it returns; failed turns are not replayed automatically.

## 0.2.2 (2026-10-20)

### Fixed

- Worktree detection no longer blocks the server on a special `.git` file (such as a FIFO), and permission errors or symlink loops no longer stop a session from starting; they are treated as "not a worktree".
- A session whose folder is a symlink into a worktree is now recognized. Bare repositories and `--separate-git-dir` repositories, whose main folder cannot be determined, are no longer grouped under the Git metadata folder.
- Sidebar search also matches a worktree session's main repository path (including its Windows drive form) and branch name.

## 0.2.1 (2026-10-20)

### Changed

- Sessions started inside a linked Git worktree (`git worktree add`) are grouped in the sidebar under their main repository instead of appearing as a separate project, and each such row shows its branch name. AIReins only reads the worktree's `.git` metadata and does not create, merge or remove worktrees.

## 0.2.0 (2026-10-19)

### Added

- Local Windows + WSL and macOS file-panel menus can open files with the system default application and folders in the file manager. The action follows workspace authorization checks and is unavailable through remote access or on native Linux.
- Markdown file previews can open local document links in the file panel, resolving relative paths from the Markdown file's directory and preserving unsaved-change confirmation. Web links open in a separate tab.

### Changed

- Light-theme inputs and floating panels use a warm off-white surface, with matching warm-gray scrollbars in explicit light mode and when following a light system theme.
- Normal and focus conversation views hide raw debug-event cards while preserving the original event records for diagnostics; normalized errors, tool results, approvals and questions remain visible under the existing view rules.
- Privacy checks now have versioned commit hooks and scan every incoming commit in CI, including filenames, commit messages and author metadata. Local handoff documents stay outside the public repository.

### Fixed

- The native Windows folder/file picker is no longer blurry on high-DPI displays, and it now comes to the front instead of flashing in the taskbar.
- Resuming a native session first stops an idle or failed AIReins worker that still owns it. Busy sessions, concurrent resumes, deletion and worker restarts are guarded against competing writers.
- Claude native-title detection retries after registering its file watcher, covering macOS watcher startup delays.
- The installer handles macOS Bash 3.2 variable and empty-array edge cases; CI fixtures use consistent shell, platform and temporary-directory behavior on macOS.

## 0.1.0 (2026-10-17)

First public release.

- The CLI command is now `aireins` (formerly `wb` / `workbench`); installation removes old symlinks that point to this repository's launcher.
- The Windows tray installs to `%LOCALAPPDATA%\AIReins` with `aireins.ico` (formerly `%LOCALAPPDATA%\workbench`); reinstalling repoints existing shortcuts and taskbar pins and leaves the old folder in place.

- English and Simplified Chinese interface, with a per-browser language preference.

- Claude Code, Codex and Kimi Code sessions in one browser UI: approvals, questions, slash commands, skills, `@` mentions, model and effort switching, interrupt and steer.
- Native history browser with folder filter; resume sessions from and into the CLIs and the VS Code extension.
- File panel: browse any directory with Git status and tabs; preview and edit supported files in your home folder, Windows drives and session folders; multi-tab terminal; Taildrop sending.
- Dispatch view for sub-agents and delegated runs.
- Phone layout; remote access through Tailscale Serve with a login allowlist; switching between computers on the tailnet.
- Windows + WSL2 installer with tray icon, Start-menu shortcut and remote gateway; the installer, launcher, tray and gateway prompts follow the system language (Simplified Chinese / English), as does the window title the tray recognizes.
- Native Linux support and experimental macOS installation/startup, platform capabilities that hide unavailable actions, and Ubuntu/macOS CI with isolated startup checks. macOS file editing and folder Taildrop remain disabled pending secure directory-fd support.
- On native Linux and macOS the terminal opens the server process's `$SHELL` (an executable absolute path, listed in `/etc/shells` when that file exists), falling back to `/bin/zsh` then bash on macOS and bash on Linux; WSL keeps bash. On native Linux and macOS the installer enables Tailscale Serve automatically when it has no configuration yet (never overwriting an existing one), and on macOS offers to `brew install` a missing Node or ripgrep.
- Strongly recommend the independent ai-usage quota panel; the installer supports optional setup and sidebar connection with `--with-ai-usage` / `--without-ai-usage`, service identity checks, preserved manifests and read-only `--check` status.
- Released under the MIT License; [NOTICE](NOTICE) lists what it does not cover.
