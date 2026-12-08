# External Open-Source Projects & Git Hosting Sync

<p><strong>English</strong> · <a href="../external-projects.md">简体中文</a></p>

> [!NOTE]
> Whether you pick a project listed on **Discover** (`应用发现`) or manually add a repository from GitHub, GitCode, or Gitee under **My Apps** (`我的应用`), **static source inspection, isolated container compilation, self-owned developer signing, and on-device verification all execute inside your own Personal Workshop**. By connecting your personal Git hosting accounts, you can also push apps you build or customize straight to your own repositories.

---

## 1. Adding & Installing External Open-Source Projects

> **`Where`**　HarmonyOS Phone → `Courier → Discover / My Apps`

### 1.1 Bookmark Repository & Run Read-Only Source Inspection
1. Pick an entry on **Discover**, or tap **`＋`** in the top-right corner of **My Apps** and paste a repository URL (plus an optional project subdirectory for multi-project repos). You don't need to type a commit SHA when bookmarking — your workshop pins the exact commit during inspection and build.
2. Open the project details, verify the repository URL, pinned `commit`, subdirectory, and open-source license, then run **Static Source Inspection (`inspect`)** — a strictly read-only scan that **does not** execute any repository build scripts.
3. Review the findings: installation can proceed only when scanning completes (`scope.complete`) with zero `blocker` items.

> [!WARNING]
> - If the report surfaces `review` advisories or lists permissions as `unknown` (meaning **unverified**, *not* permission-free), evaluate the project's purpose before proceeding.
> - Changing the target commit SHA or project subdirectory always requires a fresh inspection. While static scanning and container isolation block common hazards, third-party repositories and `hvigorfile` scripts remain external code — review sources carefully.

### 1.2 Four-Stage Cloud Build, Signing & Install Pipeline
Tap **Install** (`安装`) after inspection passes, and your workshop runs a four-stage pipeline:

| Stage | What Happens |
| :---: | :--- |
| **1. Isolated Build** | Fetches the exact pinned commit inside a restricted networkless container and runs an unsigned HarmonyOS build |
| **2. Artifact Digest Check** | Foreman streams and verifies the `SHA-256` digest of the compiled `HAP` package |
| **3. Self-Owned Signing** | Provisions a dedicated bundle name and debug profile under your workshop's AGC developer account, signs the `HAP`, and verifies signature integrity via official SDK tools |
| **4. Device Verification** | Delivers the signed package to your phone and reads back the installed bundle name and version code — marking **`Installation Succeeded`** only when they match |

> [!TIP]
> Every external project receives an independent local bundle identity inside your workshop — **never modifying the upstream repository and never overwriting Courier's own signing identity**.

### 1.3 Error Code Quick Reference

<details open>
<summary><strong>🔎 Expand / Collapse Error Code Reference</strong></summary>

<br>

| Error Code / State | Meaning & Resolution |
| :--- | :--- |
| `E_SOURCE_INSPECT_REQUIRED` | No valid inspection exists for the target revision, or a `blocker` was found. Check the inspection report, fix the repo/commit/subpath, and re-inspect. |
| `E_EXTERNAL_INSTALL_UNAVAILABLE` | External project builds are not enabled on the workshop. Check `HARMONY_SANDBOX_TRANSPORT=ssh` and `HARMONY_EXTERNAL_INSTALL_ENABLED=1`. |
| `E_EXTERNAL_INSTALL_BUSY` | Another installation task is already running for this app; wait for it to finish. |
| `E_EXTERNAL_INSTALL_UNCERTAIN` | Connection dropped during final device installation. Check your phone home screen and **Install History** (`安装记录`) before retrying. |
| `E_EXTERNAL_CLEANUP` / `cleanupPending` | The app installed and verified on your phone, and only temporary signing scratch cleanup remains. No reinstall needed. |
| `E_SANDBOX_TIMEOUT` / `E_SANDBOX_COMMAND` / `E_SANDBOX_UNAVAILABLE` | Isolated build container timed out, errored, or isn't ready. Inspect build logs in **Install History** for project compatibility or sandbox health. |
| `E_DEVICE_OFFLINE` | Phone debug channel wasn't reachable when installation started. Reconnect Courier to your workshop and retry. |
| `E_EXTERNAL_SIGN_UNCERTAIN` / `E_SIGNING_VERIFY` | Signing state uncertain or SDK signature verification failed. Check AGC project status, device registration, and certificate quota in the Workshop Console instead of retrying blindly. |

</details>

---

## 2. Connecting Git Hosting Accounts & Syncing Source Code

Your Personal Workshop can connect to your **GitHub, GitCode, or Gitee** accounts via Personal Access Tokens (PATs — **stored exclusively on your own workshop server**). In Courier's **Source & Updates** (`源码与更新`), you can look up `owner/repository` directly or pick from **My Repositories** (`我的仓库`).

### 2.1 Connect Accounts in the Workshop Console

> **`Where`**　Desktop Browser → `Workshop Console → Connections (连接管理) → Code Hosting (代码托管)`

Paste your Personal Access Token into the platform card and click **Connect GitHub / GitCode / Gitee**. The console performs a read-only identity and repository check and displays the last verification timestamp and detected scopes.

| Platform | Recommended Least-Privilege Token Scopes | Official Docs |
| :--- | :--- | :--- |
| **GitHub** | **Classic PAT**: `public_repo` (public repos only) or `repo` (including private repos), `90 days` expiration recommended (`7 days` for testing; **do not** grant `delete_repo`, `user`, `project`, key, or billing scopes). **Fine-grained PAT**: grant target repositories `Contents: Read and write`, plus `Issues` / `Pull requests` as needed. | [OAuth Scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) · [Managing PATs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) |
| **GitCode** | User profile read, Project/Repository read & write, plus `Issue` / `PR` permissions for feedback and catalog submissions. | [GitCode PAT Guide](https://docs.gitcode.com/docs/help/home/user_center/security_management/user_pat/) |
| **Gitee** | `user_info` (identity check) and `projects` (repository access), plus `issues` / `pull_requests` as needed. | [Gitee OpenAPI Docs](https://gitee.com/api/v5/swagger#/) |

> [!TIP]
> **Token Rotation**: Generate a replacement token on the hosting platform and click **Replace Token** (`更换令牌`) on the account card in your Workshop Console — existing app-to-repository bindings stay intact.

### 2.2 Everyday Repository Actions on Your Phone

> **`Where`**　HarmonyOS Phone → `Courier → My Apps`

| Goal | Workflow in Courier |
| :--- | :--- |
| **Install from a repo** | `My Apps → ＋ → Add Open-Source Repo` → pick repository, branch/commit, and subdirectory, then inspect and install. |
| **Push your AI-built app source** | `App Details → Source & Updates (源码与更新)` → pick an existing repo or create a public/private repo, preview file diffs, and push. Signing configs are stripped automatically, and private keys or oversized payloads are blocked (`≤ 2 MiB` per file, `≤ 8 MiB` total, max `500` files). |
| **Pull edits made on desktop** | After pushing commits from your PC, tap **Check Remote Updates** (`检查远端更新`) on your phone to compile and upgrade in-place under the same app identity. |
| **Send feedback on an app** | Tap **Send Feedback** (`提建议`) on App Details to preview and open an Issue on the upstream repository, and follow replies under `My Apps → Feedback & Submissions`. |
| **Publish & submit to catalog** | Open **Publish & Submit** (`发布与收录`) on App Details, or submit via [GitHub Issues](https://github.com/frankShan001/HesperCraft/issues) / [GitCode Issues](https://gitcode.com/shansjl/HesperCraft/issues) (see [App Publishing & Catalog Submission Guide](app-submission.md)). |
