# Factory Assistant: Continuous Sessions & Multi-Project Isolation

<p><strong>English</strong> · <a href="../assistant-guide.md">简体中文</a></p>

> **`Where`**　HarmonyOS Phone → `Courier → Factory Assistant (工厂助手)`

> [!NOTE]
> Open or create a conversation in **Factory Assistant** (`工厂助手`) and describe your idea in plain language. Your messages route directly to a **native persistent session** of the AI CLI running inside your cloud workshop — the AI reads and edits files, runs builds, and self-repairs compile errors inside a dedicated workspace. Follow-up tweaks, progress checks, and style changes stay in one continuous context rather than isolated one-off tickets.

---

## 1. Chat Interface & Tool Authorization Modes

### 1.1 Navigation & Composer Bar
- **Navigation**: Top-left returns to your session list; top-right starts a new chat or opens **More Options** (`更多选项`). The four bottom primary tabs remain accessible even while chatting or with the keyboard open.
- **Composer toolbar**: Tap the input box to reveal **`＋`** (attach up to `3` images or `@`-mention an existing app), switch AI tools/models, or adjust tool permissions.
- **Interrupt anytime**: Tap **Stop** (`停止`) next to the input box while the AI is running to halt the current turn, refine your instructions, and send again.
- **Session management**: Swipe left on any conversation in the history list to **Pin** (`置顶`), **Archive** (`归档`), or **Delete** (`删除`, with confirmation; swipe left on archived sessions to restore).

### 1.2 Inline Tool Cards & Three Permission Modes
Tool approval prompts, live progress, and execution outputs are unified inside **a single inline tool card**. When an action requires confirmation, tap **Allow** (`允许`), **Deny** (`拒绝`), or **Cancel** (`取消`) right on the card — buttons collapse automatically afterward while keeping the audit details intact.

| Permission Mode | Behavior | Recommended Use |
| :--- | :--- | :--- |
| **`Ask Every Time` (`每次询问`)** | Prompts on your phone before every sensitive tool operation | First-time exploration or strict step-by-step review |
| **`Auto-Approve` (`自动批准`)** | Automatically permits routine file/build operations inside the session's isolated workspace | Everyday coding, UI tweaks, and builds (Recommended) |
| **`Full Access` (`完全访问`)** | Auto-approves and permits access to other paths readable by the workshop execution user | Advanced cross-directory tasks |

> [!WARNING]
> Switching to **Full Access** requires stopping any currently running turn so the execution sandbox can restart cleanly; it **never** escalates privileges beyond the workshop's unprivileged Linux service user. Your chosen mode becomes the default for new conversations without altering existing sessions.

---

## 2. Building & Continuously Updating Apps

- **Default stack**: When you ask for an app without specifying a framework, the AI defaults to **native HarmonyOS ArkTS / ArkUI**; if you explicitly ask for HTML/web, scripts, or another stack, it follows your instructions.
- **Resuming an existing app**: Go to **`My Apps → App Details → More Info & Actions → Modify App`** (`我的应用 → 应用详情 → 更多信息与操作 → 修改应用`), describe your changes, and tap **Continue with AI** (`交给 AI 继续`) to jump right back into the app's linked conversation and workspace.
- **Trusted build, signing & install verification**: Trusted workshop tooling scaffolds the HarmonyOS project, the AI edits code and compiles inside `/work/project`, and **the workshop's delivery pipeline handles signing outside the AI sandbox (signing private keys never enter the AI workspace)**. Tap **Download & Install** (`下载安装`) on the **Package Ready** (`安装包已就绪`) card, or check **`My Apps → App Details → Install History`** (`安装记录`) anytime.

> [!IMPORTANT]
> An app is marked **`Installed` (`已安装`)** only after the phone completes installation and reports back the verified bundle name and version code.

---

## 3. Disconnect Recovery & Scroll Preservation

| Scenario | Behavior |
| :--- | :--- |
| **Screen lock / brief network drop** | Your cloud AI continues running the active turn; when Courier reconnects, all missed progress events sync automatically. |
| **Unexpected workshop process restart** | Courier reports the interruption honestly and **never** blindly replays side-effecting commands; your next message resumes from the saved native CLI context and workspace. |
| **Page switching / reading history** | Returning from App Details or Install History restores your exact scroll position and expanded tool cards; while scrolled up reading older messages, incoming replies won't yank you to the bottom (tap the down-arrow FAB to jump down). |

---

## 4. Studio Projects: Multi-Project Isolation in One Conversation

A single conversation can coordinate **multiple independent HarmonyOS app projects**. Each project maintains its own directory, working copy, native AI CLI context, and execution log, while bundle IDs, signing identities, and install receipts remain managed by the workshop's app registry.

### 4.1 Multi-Project Dispatch & Concurrency
- Open **`Chat Options → Session Projects`** (`对话选项 → 会话工程`) to create projects and select up to **`4` target projects** for a single message; if none are checked manually, the coordinator routes semantically (asking for confirmation whenever ambiguous).
- When addressing multiple projects at once, the chat keeps your single prompt while each project worker receives only its own scoped assignment, modifies only its own workspace, and reports back labeled with its project name.
- Projects execute sequentially by default; administrators can tune global worker concurrency via `STUDIO_MAX_WORKERS=1..8` (default `1`). Individual project cards support targeted stop, while the main chat Stop button halts all queued and running projects in the conversation.

### 4.2 Filesystem, Network & Signing Isolation
- Under the task state directory, a private `studio/` tree separates project registries, working copies, checkpoints, read-only provenance snapshots, and formal build directories.
- Each AI project container mounts **only** its own working copy at `/work` (source rooted at `/work/project`) — never sibling projects, signing private keys, or the host root filesystem.
- Direct outbound internet access is disabled inside project containers; traffic passes solely through a per-container Unix-socket egress proxy restricted to configured model endpoints and official CLI domains. Formal unsigned builds run in a **completely networkless container (`--network none`) with zero AI credentials and read-only SDK/JDK mounts**.

### 4.3 Checkpoints & Experimental Branches
Creating a checkpoint pauses the container first to freeze writes. Formal builds bind the project ID, working copy, execution fence, source manifest, and artifact `SHA-256`; only a matching `buildId` can proceed to AGC signing and phone delivery. You can fork experimental branches from any checkpoint or roll back at any time.

<details>
<summary><strong>🛠️ Admin Reference: Legacy Session Migration & Periodic Cleanup</strong></summary>

<br>

- **Legacy mixed-workspace migration**: Pre-isolation workspaces are never rewritten automatically. Run `studio-migrate.cjs inventory SESSION_ID` as admin on the server, inspect the directory mapping, and run `adopt SESSION_ID REVIEW_JSON` (with `confirmNewContext: true`) to copy files cleanly into isolated project working copies.
- **Routine maintenance**: Run `src/public/control-plane/scripts/studio-admin.cjs` as `root` (`init`, `list`, `checkpoint`, `fork`, `restore`, `retire`, `reconcile`, `cleanupPlan`, `cleanup`) to prune finished temporary build copies older than `14` days while **permanently preserving all source code, checkpoints, signing identities, and install history**.

</details>
