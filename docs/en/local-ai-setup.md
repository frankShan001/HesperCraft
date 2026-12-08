# Deploy with an AI Assistant & MCP Integration

<p><strong>English</strong> · <a href="../local-ai-setup.md">简体中文</a></p>

> [!NOTE]
> **Best for**: Developers who prefer letting an AI coding assistant handle server inspection and setup — works with both a **local AI assistant on your desktop** (over SSH) and an **AI CLI already installed on your target Linux server**.  
> This guide covers two workflows: **Part 1 — Read-only inspection and workshop deployment via AI**, and **Part 2 — Connecting your desktop AI to the workshop via MCP for log diagnostics**. Browser onboarding and phone pairing share the unified [6-Step Onboarding & Phone Pairing Guide](workshop-setup.md#2-sign-in-to-the-console-and-run-the-6-step-wizard).

---

## 1. Let an AI Assistant Inspect & Deploy Your Workshop

> **`Where to run`**　Desktop AI assistant (via SSH) or AI CLI on the target Linux server

### 1.1 Send the Deployment Prompt

Copy and send the prompt below to your AI assistant:

```text
Please read docs/en/local-ai-setup.md and docs/en/workshop-setup.md in https://github.com/frankShan001/HesperCraft, inspect my server environment in read-only mode, and help me deploy a HesperCraft Personal Workshop. Prefer reusing my existing server, domain, TLS certificates, reverse proxy, and installed AI tools. Tell me which prerequisites are still missing and what configuration changes you plan to make, wait for my confirmation, and then execute the installation and verify the Workshop Console endpoint.
```

### 1.2 Review the Read-Only Inspection & Confirm Installation

Your AI assistant will run a read-only check (`install.sh --inspect`) on the target host, inventory OS specs, existing web sites/ports, and any missing materials (such as the Huawei Linux Command Line Tools archive, its `SHA-256`, or an ACME email). Once you review and approve the plan, the AI executes the installation and returns your Workshop Console URL.

<p align="center">
  <img src="../assets/workshop-setup/ai-deploy-inspect.png" width="680" alt="AI assistant performing read-only inspection and presenting reusable resources and deployment plan"><br>
  <sub>Figure 1: The AI assistant runs a read-only inspection first and waits for your approval before installing</sub>
</p>

<p align="center">
  <img src="../assets/workshop-setup/interactive-wizard.png" width="680" alt="Completed workshop installation printing the Workshop Console URL"><br>
  <sub>Figure 2: Installation outputs the Workshop Console URL and initial password 666666 (example IP shown)</sub>
</p>

<details>
<summary><strong>🤖 Reference for Assisting AI Agents: Server Inspection & Execution Protocol</strong></summary>

<br>

#### 1. Run Read-Only Inspection on the Target Host
Open a shell under the normal user account where the AI CLI runs (if running from a developer workstation or sandbox, state your observation vantage point clearly and verify on the actual target server; passwords and secret keys must always be entered by the user):

```sh
git clone --depth 1 --branch v2.2.7 https://github.com/frankShan001/HesperCraft.git /tmp/hespercraft-inspect
bash /tmp/hespercraft-inspect/src/public/control-plane/scripts/install.sh --inspect
```

(Or directly via GitCode raw API: `curl -fsSL https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/src/public/control-plane/scripts/install.sh?ref=v2.2.7 | bash -s -- --inspect`.)

#### 2. Inventory Existing Resources
Check Linux distro, CPU architecture, system Python (`3.10+`), `systemd`, available RAM and disk, any pre-existing workshop installation, listening TCP ports and owning services, DNS records, reverse proxy paths, and TLS certificate renewal setup. If `8765`, `8766`, `7101`, or `9100` is already bound by another service, confirm ownership with the user first.

#### 3. Propose a Tailored Plan & Wait for User Confirmation
- **Reusing an existing reverse proxy**: Configure separate HTTPS origins/ports for mobile API access and admin-only console access, and confirm `TCP 9100` on the mobile hostname reaches the workshop directly or via L4 stream passthrough.
- **Workshop-managed certificates**: Confirm inbound `TCP 80 / 443 / 9443` and ACME terms acceptance.
- **openEuler / ARM64**: Check system package repositories for missing packages; on `ARM64`, confirm native Huawei Command Line Tools compatibility and choose an architecture-compatible AI CLI.

Present a concise summary (reused assets, missing items, planned site/port changes, and items requiring real-phone verification). See [Network Ports Reference](workshop-setup.md#materials).

#### 4. Execute After User Approval
With official Huawei Command Line Tools and its `SHA-256` ready, run `setup-from-git.py` from a `root`-owned checkout (pass `--origin` and `--proxy-origin` when reusing a proxy, or execute from a prepared manifest via `setup-node.py --config /root/harmony-install/output/setup-manifest.json --execute`). Preserve existing manifests and identities for idempotent resume. Huawei login, AGC credentials, and phone approvals must be performed by the user personally. See [Control Plane Installer Docs](../../src/public/control-plane/README.md).

#### 5. Verify Endpoints & Existing Host AI CLIs
When reusing a reverse proxy, merge the generated mobile and admin snippets into your proxy configuration, test config syntax, and reload; verify existing sites, mobile HTTPS, restricted admin console HTTPS, and Relay `TCP 9100`. To detect pre-installed user-space AI CLIs (e.g., under `nvm`), run `--inspect` as that non-root user (`aiCliOnPath`); pass `--skip-codearts-bundle` during initial setup if reusing another CLI.

</details>

> [!IMPORTANT]
> **Next Step: Initialize the Workshop & Pair Your HarmonyOS Phone**  
> Password rotation, AGC credentials, and device approval must be completed by you in the browser. Continue to **[Sign In to the Console & Run the 6-Step Onboarding Wizard](workshop-setup.md#2-sign-in-to-the-console-and-run-the-6-step-wizard)**.

---

<a name="connect-desktop-ai-via-mcp"></a>

## 2. Connect Your Desktop AI via MCP (Optional)

> **`Where to run`**　Desktop Browser → `Workshop Console → Connections (连接管理) → MCP Access (MCP 接入)`

Once your workshop is online, you can issue a **read-only** or **controlled admin** MCP connection for your desktop AI client (using the [MCP 2025-11-25 Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) with `Authorization: Bearer ...` headers) so your desktop AI can inspect build or installation logs on your behalf.

1. Open **`Connections (连接管理) → MCP Access (MCP 接入)`**, enter a client name, choose permissions (default: **`Read-Only` / `只读`**) and expiration (default: `30 days`), then click **Create Client & Show Config** (`创建客户端并显示配置`).
2. Copy the generated JSON snippet immediately and paste it into your desktop AI client's MCP settings.

> [!WARNING]
> **The bearer secret is displayed only once** in the creation response — navigating away or closing the console clears it without saving to browser storage. If lost, simply revoke the old client and create a new one. MCP never grants arbitrary SSH, shell, or root filesystem access, and cannot change admin passwords or approve phone pairings.

<p align="center">
  <img src="../assets/node-console/mcp-create-client.png" width="640" alt="Creating an MCP client with name, permission scope, and expiration"><br>
  <sub>Figure 3: Issuing a dedicated read-only MCP credential for a desktop AI assistant</sub>
</p>

<details>
<summary><strong>📖 View MCP Tool Scopes & Sample Troubleshooting Prompts</strong></summary>

<br>

| Scope | Exposed MCP Tools |
| :--- | :--- |
| **`Read-Only` (`只读`, default)** | `node_overview`, `cli_list`, `cli_jobs`, `model_profiles`, `factory_list`, `factory_detail`, `task_logs`, `service_logs`, `agc_status`, `notification_status` |
| **`Admin` (`管理`)** | All read-only tools plus `cli_install_plan`, `cli_install`, `model_activate`, `model_test`, `model_configure`, `cli_authorization_start`, `cli_authorization_status`, `agc_check`, `agc_configure`, `notification_authorization_start`, `notification_authorization_status`, `notification_configure` (mutations require `confirm: true`; billable model calls require `confirmUsage: true`) |

- **Diagnose a failed app installation**: *"Please check the most recent failed installation task and stage logs through my read-only workshop MCP connection. Tell me whether it stopped at source inspection, compilation, signing, download, or device install, and what I should do next."*
- **Resume unfinished onboarding**: *"Check my workshop overview, AGC signing status, CLI install jobs, and model profiles, and list which onboarding step I still need to finish in the console."*

</details>

---

<a name="server-ai-cli-installation"></a>

## 3. Ask Server AI to Help Install Additional CLIs

If your workshop is already running and you want an AI assistant on the server to help install a cloud CLI that does not yet have a built-in one-click managed recipe, copy the guided prompt from that tool's page in the Workshop Console, or see the [AI-Assisted CLI Installation Template](../../src/public/control-plane/docs/ai-assisted-cli-installation.md) and [Cloud CLI Support Matrix](linux-operations.md#3-cloud-ai-cli-sources-and-support-boundaries).
