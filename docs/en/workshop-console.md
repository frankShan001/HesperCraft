# Workshop Console & Offline Push Notifications

<p><strong>English</strong> · <a href="../workshop-console.md">简体中文</a></p>

> [!NOTE]
> **Terminology**  
> Across the web console and mobile client, **Workshop** (`工作室`) refers to your self-hosted cloud connection and execution environment, while **Factory Assistant** (`工厂助手`) refers to the AI app-creation tab in Courier. Custom workshop names, session transcripts, and diagnostic logs preserve their original text.

---

## 1. Sign-In & Onboarding Wizard

> **`Where`**　Desktop Browser → `https://<WORKSHOP_HOST>:9443/console/`

- **First sign-in & mandatory password change**: Fresh workshops start with initial password `666666`. Setting your `8–128` character password opens the **Onboarding Wizard** (`初始化向导`); upgrades on existing workshops preserve your current credentials.
- **6-step wizard**: Progress sits on the left on wide screens and along the top on narrow screens. **Next** (`下一步`) unlocks once required checks pass (e.g., *App Signing* must show `项目访问已验证` before advancing to *Connect AI*). You can revisit unlocked steps anytime, skip *Test Notifications* via **Skip Notifications & Continue** (`跳过通知，继续`), and click **Enter Overview** (`进入总览`) once your first AI-built app installs. Reopen the wizard later under **`Workshop Settings → First-Time Setup`** (`工作室设置 → 首次配置`; see [First-Time Deployment & Phone Pairing](workshop-setup.md)).

> [!WARNING]
> **What if Step 1 shows "Not Configured" / "Pending Check"?**  
> If `Web Console · Online` (`网页管理台 · 在线`) is green while the status executor shows `未配置` (*Not Configured*) and the remaining services show `待检测` (*Pending Check*), check your server terminal to confirm installation finished cleanly, then click **Re-check** (`重新检查`) to query Relay, Foreman, and build toolchain health.

<p align="center">
  <img src="../assets/node-console/node-checks-pending.png" width="680" alt="Wizard showing pending service checks when the executor is not yet configured"><br>
  <sub>Figure 1: When services are not yet ready, the wizard highlights Pending Check items and links to setup docs</sub>
</p>

---

## 2. Console Pages & Credential Safety

| Console Page | Purpose |
| :--- | :--- |
| **`Overview` (`总览`)** | View recent activity and service health; *App Signing* reads the live AGC verification state. |
| **`App Management` (`应用管理`)** | Inspect bundle names, bundle types, provenance, versions, and delivery receipts for personal apps; verify on the physical phone whenever a status is uncertain. |
| **`Session History` (`会话历史`)** | Browse and search conversations, filtered by AI CLI; deleting a session does not delete built apps or delivery tasks. |
| **`Activity Records` (`操作记录`)** | Reached via **All Activity** (`全部操作`) on Overview; inspect chat turns, app builds, external deliveries, and stage logs (CLI install jobs appear under *AI Tools*). |
| **`Logs` (`日志`)** | View filtered service diagnostics and export the current page; **never echoes** raw secrets, tokens, or internal model reasoning. |
| **`AI Tools` (`AI 工具`)** | Select CLIs, inspect managed recipes, trigger installations, authorize accounts, and run model tests (installation, auth, and live call verification are tracked separately). |
| **`Models & API Keys` (`模型与 API Key`)** | Centrally manage model endpoints, API keys, and enabled model IDs — **save once and share across all compatible CLIs**. |
| **`Connections` (`连接管理`)** | Phone pairing QR & device approvals, Git hosting PATs, and desktop AI [MCP Access](local-ai-setup.md#connect-desktop-ai-via-mcp). |
| **`Workshop Settings` (`工作室设置`)** | App Signing (AGC API Client & paired-phone registration toggle), Test Notifications, account security, and onboarding progress. |

<p align="center">
  <img src="../assets/node-console/overview-status.png" width="680" alt="Overview page showing service health and verified AGC project access"><br>
  <sub>Figure 2: The Overview card summarizes service health and AGC signing status at a glance</sub>
</p>

<details>
<summary><strong>📐 Layout Behavior, Log Exports & Credential Visibility Rules</strong></summary>

<br>

- **Distinct status badges**: `项目访问已验证` (*Project Access Verified*), `发送端已配置` (*Push Sender Configured*), and `模型已验证` (*Model Verified*) represent separate checks and never substitute for one another; re-testing a model always requires clicking **Re-verify Model** (`重新验证模型`) and confirming quota usage.
- **Credential input protection**: `AK/SK`, `API Key`, `AGC Client Secret`, and repository PAT inputs use readable text fields for accurate pasting (while the admin password uses a masked password field). Saved secrets are **never echoed back and never written to browser storage**. Switching browser tabs pauses polling while keeping unsaved drafts and one-time MCP snippets intact; switching console pages, closing a form, signing out, or reloading clears unsaved secrets.

</details>

---

## 3. AI Tools & Unified Model Service

### 3.1 Tool List & Layered Statuses

If a tool shows **`当前 AI 状态待核对`** (*AI Status Pending Verification*), click **Re-check Status** (`重新检查状态`) — this queries local state **without invoking any model or clearing credentials**. Re-authenticate only when the page explicitly reports expired authorization.

<p align="center">
  <img src="../assets/node-console/ai-status-retry.png" width="680" alt="Re-check Status button when AI tool status is temporarily unverified"><br>
  <sub>Figure 3: Click Re-check Status without risking existing credentials</sub>
</p>

- **Color & ordering**: Ready (green) → Activatable (blue) → Needs Config (amber) → Not Installed (gray). Viewing a tool card **never** switches your active CLI or triggers installation.
- **Independent layers**: **Installation**, **Configuration**, **Account Authorization**, and **Last Live Call** are tracked independently. Transient network or quota errors **never** wipe stored account authorizations.

### 3.2 Model Verification vs. Factory Assistant Readiness

> [!IMPORTANT]
> The console strictly distinguishes **`Installed`**, **`Model Test Passed`**, and **`Factory Assistant Ready`** — passing a one-shot model test does not automatically mean a CLI supports continuous mobile app creation.

| AI Tool | One-Shot Model Test | Factory Assistant (Continuous Mobile Creation) |
| :--- | :--- | :--- |
| **Huawei Cloud CodeArts (`华为云码道`)** | Official models & compatible 3rd-party endpoints | Native HTTP/SSE persistent sessions, resume & workshop MCP tools |
| **CodeBuddy / Qwen Code / Gemini CLI** | Supported | ACP persistent session adapter integrated (requires tool install, auth & verified model) |
| **Codex CLI / Claude Code / DeepSeek Harness** | Supported | Persistent session adapter not yet wired; cannot be set as active Factory Assistant tool yet |
| **Other CLIs** | Guided setup | Not yet wired |

### 3.3 Configuring and Reusing Model Services

Aside from CodeArts `AK/SK` and web QR OAuth logins, all API-key model endpoints can be shared through **Models & API Keys** (`模型与 API Key`):

1. Open **`Models & API Keys → Add Model Service`** (`添加模型服务`), enter a name, protocol type, HTTPS Base URL, and API Key, then click **Scan Available Models** (`扫描可用模型`, read-only catalog lookup; or enter up to `32` model IDs manually).
2. Check the models you want to enable and click **Save Service** (`保存服务`) — every compatible installed (and future) CLI inherits them automatically.
3. Open your target CLI's **Available Models** (`可用模型`), click **Verify Model** (`验证模型`), and once passed, click **Set as Default for New Sessions** (`设为新会话默认`).

| Protocol Type | Automatically Wired CLIs | Base URL |
| :--- | :--- | :--- |
| **OpenAI-Compatible** | CodeBuddy, Qwen Code, DeepSeek Harness, CodeArts (custom models) | Provider's HTTPS Base URL |
| **OpenAI Native** | Codex CLI | CLI native endpoint |
| **Anthropic Native** | Claude Code, CodeArts (custom models) | CLI native or provider endpoint |
| **Google Native** | Gemini CLI | CLI native endpoint |

---

## 4. Huawei Cloud CodeArts Setup

### How to Obtain CodeArts AK/SK

1. Sign in to a Huawei Cloud account with CodeArts enabled, open **`My Credentials → Access Keys`** (`我的凭证 → 访问密钥`), and download `credentials.csv` when creating a key (`Secret Access Key` is downloadable only once; see [Huawei Cloud Access Keys](https://support.huaweicloud.com/usermanual-ca/ca_05_0003.html)).
2. In **`AI Tools → Huawei Cloud CodeArts → Configure Credentials`**, import the CSV via **Import from Huawei Cloud Key File** (`从华为云密钥文件填写`) or paste `AK` / `SK`, then click **Save CodeArts Config** (`保存码道配置`).
3. Verify a model under **Available Models** and set it as the default for new sessions.

> [!TIP]
> CodeArts `AK/SK` are Huawei Cloud IAM keys — **distinct from** your Huawei Developer AGC `Client ID / Client Secret`.

### Using Third-Party Models inside CodeArts

After saving an OpenAI-compatible or Anthropic service under **Models & API Keys**, open **`AI Tools → Huawei Cloud CodeArts → Model Connection Test`**. Third-party services reuse your saved API key directly **without consuming built-in CodeArts model credits**. Once verified, select them in **Available Models** or inside Courier's **`Tools & Models`** (`工具与模型`) selector.

---

## 5. Session CLI Binding & Recovery

- Every active conversation stays bound to the CLI that accepted its first turn; **Set as Default for New Sessions** affects only newly created chats. Switching models within the same CLI applies to subsequent turns, while switching to a different CLI prompts creating a fresh session.

| Failure Scenario | System Behavior & Recovery |
| :--- | :--- |
| **CLI or account temporarily unavailable** | Preserves history and draft, pauses sending; click **Restore CLI Config** (`恢复 CLI 配置`), then click **Re-check** (`重新检查`) in the chat. |
| **Model profile invalidated** | Pick another verified model under the same CLI without losing the conversation. |
| **Native CLI session state missing** | Preserves chat transcript read-only and prompts starting a new session — never silently downgrades to a different CLI. |
| **Config changed mid-send** | Retains your unsent message on the phone so you can tap **Continue Sending** (`继续发送`) once ready. |

---

## 6. Configuring Offline Push Notifications (Optional)

> **`Where`**　Desktop Browser (`Workshop Settings → Notifications / 通知`) + HarmonyOS Phone

Without Push notifications, cloud builds still complete normally and sync as soon as you open Courier. With Push enabled, build-and-sign completion alerts appear in your phone's system notification tray even when Courier is closed.

### Setup Steps

1. Confirm AGC API Client credentials and Courier's AGC project are verified under **`Workshop Settings → App Signing`**.
2. Open **`Workshop Settings → Notifications`** (`通知`), click **Generate Huawei Auth QR Code** (`生成华为授权二维码`), and scan with your Huawei Developer account to authorize.
3. Once the card advances to `待完成配置` (*Ready to Configure*), click **Enable & Configure Test Notifications** (`开通并配置测试通知`). Your workshop enables Push Kit for the project and provisions a project-scoped service account key stored exclusively on your server.
4. **Update Courier's Debug Profile**: Courier must be signed with a Push-enabled debug profile. If Courier was installed earlier without Push capability, refresh its debug profile and **rebuild/reinstall Courier in-place using the exact same signing certificate and identity** (never regenerate signing keys).
5. In Courier on your phone, open **`Settings → Messages & Task Notifications`** (`配置管理 → 消息与任务通知`), grant system notification permission, and sync remote push registration.

<p align="center">
  <img src="../assets/node-console/push-authorization.png" width="640" alt="Test Notifications card ready to enable after Huawei QR authorization"><br>
  <sub>Figure 4: After Huawei QR authorization succeeds, click Enable & Configure Test Notifications</sub>
</p>

> [!IMPORTANT]
> **Test Notification Boundaries**
> - **Daily quota**: Uses Huawei Push test-message mode (`testMessage=true`), capped at **`1,000` successful REST pushes per AGC project per day** (targeted per single paired device).
> - **Category**: Uses the default `MARKETING` category requiring no extra commercial entitlement approval.
> - **Notification ≠ Installed**: Receiving *"Build & Signing Complete"* means the signed package is ready on your workshop — tap the notification to open Courier and finish installation.
