# Linux Low-Level Packaging, AI Runtime Containers & CLI Reference

<p><strong>English</strong> · <a href="../linux-operations.md">简体中文</a></p>

> [!NOTE]
> **For Advanced Linux Administrators & Air-Gapped Environments**  
> Setting up a standard Personal Workshop? Start with [First-Time Deployment & Phone Pairing](workshop-setup.md) or [Deploy with an AI Assistant](local-ai-setup.md) instead. This reference covers release archive packaging, offline/air-gapped bootstrap, controlled in-place upgrades, OCI AI runtime images, and the 21 cloud AI CLI integration boundaries.

---

## 1. Release Packaging, Offline Bootstrap & Controlled Upgrades

A node release bundle deploys the single-owner control plane, runtime services, and isolated Linux service identities:
- Control Plane listens on loopback `127.0.0.1:8765` (admin console) and `127.0.0.1:8766` (mobile API; configurable).
- AI CLIs, official accounts, HarmonyOS SDK, AGC signing, Relay, Foreman, and HDC are configured and verified as independent stages; bootstrapping **never** installs AI CLIs automatically and **never** overwrites an existing Relay or Nginx instance behind your back.
- Recommended host: `Ubuntu 24.04 LTS (x86_64)` with at least `2 vCPUs / 2 GB RAM / 20 GB disk`.

### 1.1 Build a Release Archive & Transfer Securely

On a developer workstation with Git, `Node.js 24`, and npm, run from the repository root (`--output-directory` must be an absolute path):

```sh
git clone https://github.com/frankShan001/HesperCraft.git
cd HesperCraft
npm ci --prefix src/public/delivery --workspaces=false --ignore-scripts --no-audit --no-fund
npm ci --prefix src/public/catalog --workspaces=false --ignore-scripts --no-audit --no-fund
node src/public/control-plane/scripts/package-node.cjs --output-directory "$PWD/local/release"
```

This produces `harmony-node-*.tar.gz`, `.sha256`, and `.manifest.json` (containing Control Plane, Foreman, Relay, Delivery, project templates, and Catalog with locked `json5 2.2.3` — **excluding** `local/`, signing keys, or private credentials). Transfer the tarball, out-of-band `SHA-256`, and `bootstrap-node.py` to the target server over a trusted channel.

### 1.2 Dry-Run Preflight & Bootstrap Execution

Assuming a `root`-owned `Node.js 24` installation exists at `/opt/node-v24` (with `bin/node` and `lib/node_modules/npm/bin/npm-cli.js`):

```sh
# Step 1: Read-only preflight plan
python3 bootstrap-node.py \
  --archive /tmp/harmony-node-0.2.0-YYYYMMDDTHHMMSSZ.tar.gz \
  --sha256 '<OUT_OF_BAND_64_HEX_SHA256>' \
  --origin 'https://<PUBLIC_IP_OR_HOST>' \
  --browser-origin 'https://<PUBLIC_IP_OR_HOST>:9443' \
  --runtime-bin /opt/node-v24
```

<details>
<summary><strong>📎 Optional Flags: Command Line Tools / Offline Python Wheelhouse / Legacy Lab Signing CLI</strong></summary>

<br>

- Full Linux Command Line Tools: append `--sdk-home /opt/command-line-tools --java-home /opt/jdk`.
- Offline Python dependencies: stage an architecture-matching wheelhouse directory (traversable by `harmony-foreman` and not world-writable) and append `--install-dependencies --wheelhouse /absolute/wheels`.
- Legacy Lab signing CLI only: append `--install-lab-signing-cli --npm-cache /absolute/npm-cache`.

</details>

Once the plan looks right, re-run as `root` with **`--execute`**:

```sh
sudo python3 bootstrap-node.py \
  --archive /tmp/harmony-node-0.2.0-YYYYMMDDTHHMMSSZ.tar.gz \
  --sha256 '<OUT_OF_BAND_64_HEX_SHA256>' \
  --origin 'https://<PUBLIC_IP_OR_HOST>' \
  --browser-origin 'https://<PUBLIC_IP_OR_HOST>:9443' \
  --runtime-bin /opt/node-v24 \
  --execute
```

> [!TIP]
> `bootstrap-node.py` verifies per-file `SHA-256` digests before executing any bundled code, unpacks into `/opt/harmony-factory/node`, provisions dedicated `harmony-control`, `harmony-foreman`, `harmony-tools`, and `harmony-ai` Linux users, and creates `/var/lib/harmony-node/packages`. Initial console password is `666666` (must be rotated on first login).

Verify local loopback health after bootstrap:

```sh
systemctl status harmony-control.service --no-pager
systemctl is-enabled harmony-foreman.service
curl --silent --output /dev/null --write-out '%{http_code}\n' -H 'Host: <PUBLIC_IP_OR_HOST>:9443' http://127.0.0.1:8765/console/
curl --silent --output /dev/null --write-out '%{http_code}\n' -H 'Host: <PUBLIC_IP_OR_HOST>' http://127.0.0.1:8766/console/
```

### 1.3 AGC Debug Signing Provisioning

New apps automatically provision debug signing via the AGC Connect API: a single workshop and API Client can share one managed debug certificate & private key while **giving every app its own distinct bundle name, AGC app record, and debug profile** ([Huawei AGC forum reference](https://developer.huawei.com/consumer/cn/forum/topic/0203200134691581620)).

> [!WARNING]
> If `E_AGC_DEVICE_REGISTRATION_UNCERTAIN`, `E_AGC_UNCERTAIN`, or `E_AGC_CERT_CREATE_REJECTED` occurs, the workshop preserves private journal entries for read-only reconciliation — **never delete journals, lockfiles, or private keys to force blind retries** ([Huawei signature troubleshooting FAQ](https://developer.huawei.com/consumer/cn/doc/doccenter-tools-faq/signature-service-troubleshooting-0001)).

### 1.4 Controlled In-Place Upgrade

Keep the previous release archive and its digest alongside the new archive, `upgrade-node.py`, and `bootstrap-node.py`. The upgrader verifies both archives and checks byte-for-byte parity of live `src/` and `docs/` against the old archive before applying (append `--execute` once verified idle):

```sh
python3 upgrade-node.py \
  --old-archive /absolute/old-harmony-node.tar.gz --old-sha256 '<OLD_SHA256>' \
  --new-archive /absolute/new-harmony-node.tar.gz --new-sha256 '<NEW_SHA256>'
```

Only `harmony-control.service` is restarted; previous code is archived under `/opt/harmony-factory/node-releases/<oldSourceSHA>/`, leaving pairings, signing materials, and state under `local/`, `/var/lib/`, and `/etc/` untouched.

<details>
<summary><strong>❄️ Cold Air-Gapped Nodes: Artifact Verification, Runtime Install & Hvigor Warmup</strong></summary>

<br>

```sh
# 1. Read-only offline check
python3 cold-init.py check --runtime-bin /opt/node-v24 \
  --java-home /opt/jdk --sdk-home /opt/command-line-tools
python3 cold-init.py verify-artifacts --manifest /root/staging/artifacts.json

# 2. Offline install of Node, JDK & Command Line Tools
sudo python3 install-runtime.py --manifest /root/staging/runtime.json --target /opt/harmony-runtime

# 3. Offline Hvigor wrapper (pinned pnpm@10.28.2, SHA-256: afa99b0b4b3d11c1dad2b472f9318ae2c78673829749ded527f89f09071479a7) & SDK warmup
sudo python3 /opt/harmony-factory/node/src/public/control-plane/scripts/hvigor-warmup.py --canary-id <id>
sudo python3 /opt/harmony-factory/node/src/public/control-plane/scripts/hvigor-warmup.py --prepare-foreman
```

</details>

---

## 2. Cloud Workshop AI Runtime Container (OCI)

`aiRuntime` uses an OCI image pinned by archive `SHA-256` and immutable image ID (based on [official `node:24-bookworm-slim`](https://hub.docker.com/_/node) / [upstream Dockerfile](https://github.com/nodejs/docker-node/blob/main/24/bookworm-slim/Dockerfile)). It includes base system libraries, `/usr/bin/env`, shell, CA certificates, and Git; managed CLIs and the standalone Node runtime are mounted read-only by the helper — **zero accounts, API keys, SDKs, or signing materials live inside the image**.

Online Git deployments pull the pinned `linux/amd64` digest via Skopeo; air-gapped environments can build the OCI tarball on a workstation from [`src/public/control-plane/runtime/Dockerfile`](../../src/public/control-plane/runtime/Dockerfile):

<details>
<summary><strong>🐳 Offline OCI Build & Networkless Podman Smoke Check</strong></summary>

<br>

```powershell
$baseTag = 'docker.io/library/node:24-bookworm-slim'
docker pull --platform linux/amd64 $baseTag
$baseDigest = docker image inspect --format '{{index .RepoDigests 0}}' $baseTag
New-Item -ItemType Directory -Force local/runtime | Out-Null
$archive = (Join-Path (Resolve-Path local/runtime).Path 'harmony-ai-runtime-linux-amd64.oci.tar')
docker buildx build --platform linux/amd64 `
  --build-arg "NODE_BASE=$baseDigest" `
  --file src/public/control-plane/runtime/Dockerfile `
  --output "type=oci,dest=$archive,name=localhost/harmony-ai-runtime:node24-bookworm" `
  src/public/control-plane/runtime
Get-FileHash -Algorithm SHA256 $archive
```

Load on the server with `podman load --input` and run a networkless read-only check:

```sh
podman run --pull=never --rm --network none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --user 1000:1000 \
  localhost/harmony-ai-runtime:node24-bookworm \
  /bin/sh -ec 'test -x /usr/bin/env; test -x /bin/bash; command -v git >/dev/null; node --version'
```

</details>

---

## 3. Cloud AI CLI Sources and Support Boundaries

The table below documents all **21 CLI candidates** cataloged under `src/public/control-plane/src/tools/`. Only tools installed via a managed recipe and verified with `--version` inside a `--network none` container record `runtimeToolEvidence` bound to exact version + image ID:

- **Factory Assistant persistent sessions**: **Huawei Cloud CodeArts** via native HTTP/SSE; **CodeBuddy Code, Qwen Code, and Gemini CLI** via ACP session adapters.
- **Headless one-shot model verification**: `agent-cli.cjs` covers CodeBuddy Code, Qwen Code, Codex CLI, Claude Code, Gemini CLI, and DeepSeek Harness (DSH), plus CodeArts' dedicated connection tester (references: [Codex exec](https://github.com/openai/codex/blob/main/codex-rs/exec/src/cli.rs) · [Claude Code headless](https://code.claude.com/docs/en/headless) · [Gemini CLI headless JSON](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md) · [Qwen Code headless](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)).

| Tool | Distribution & Tier | Linux Requirements, Auth & Integration Notes | Official References |
| :--- | :--- | :--- | :--- |
| **Huawei Cloud CodeArts (`华为云码道`)** | Commercial; native offline bundle (`installed_recipe`) | Pinned CN `26.11.1` Linux x64 native archive (`76,507,661` bytes, `SHA-256` `3542be848b3ffe5cf8b02a71e6689d47689f7e2634edcc3d74caed9869bd6615`; `agentkernel` ELF `169,646,208` bytes, `SHA-256` `51d763f7b937211c76648096b3c9c6607197cde5f92ff08616bfe844cb3ab299`). Extracts ELF directly (never runs TLS-disabling wrapper scripts); sets `JSC_numberOfGCMarkers=1` on probe. Supports IAM `AK/SK` or unified model services (`~/.codeartsdoer/codearts_cli.json`). | [Install](https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0005.html) · [Auth](https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0026.html) · [CLI](https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0034.html) · [Custom Models](https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_00022.html) |
| **CodeBuddy Code** | Commercial; npm `@tencent-ai/codebuddy-code` (`installed_recipe`) | Node.js `≥18.20.8`; supports web QR OAuth (via local gateway) or unified model service. | [Install](https://www.codebuddy.cn/docs/cli/installation) · [Quickstart](https://www.codebuddy.cn/docs/cli/quickstart) |
| **Qwen Code** | Open-source; npm `@qwen-code/qwen-code` (`installed_recipe`) | Node.js `22+`; uses unified model service or Qianwen API Key (legacy Qwen OAuth retired). | [Quickstart](https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/) · [Auth](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/) |
| **Gemini CLI** | Open-source; npm `@google/gemini-cli` (`installed_recipe`) | Node.js `20+`; supports ACP continuous sessions and headless `-p` calls. | [Install](https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/installation.mdx) · [Auth](https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/authentication.mdx) |
| **Codex CLI** | Open-source; npm `@openai/codex` (`installed_recipe`) | Node.js `20+`; supports headless `codex exec` calls. | [CLI Docs](https://learn.chatgpt.com/docs/codex/cli) · [Cookbook](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex) |
| **Claude Code** | Commercial; npm `@anthropic-ai/claude-code` (`installed_recipe`) | Node.js `22+`; native entrypoint verified for `2.1.318` Linux x64 glibc optional package; supports `claude -p`. | [Setup](https://code.claude.com/docs/en/setup) · [Headless](https://code.claude.com/docs/en/headless) |
| **DeepSeek Harness (DSH)** | Open-source MIT; npm `@deepseek-ai/dsh` (`installed_recipe`) | Pinned preview `0.2.1-rc.5`, Node.js `≥24.9.0`; configured via unified model service. | [Repo](https://github.com/deepseek-ai/deepseek-harness/blob/master/README.md) · [Headless](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md) |
| **OpenCode / Copilot / Cline / Crush** | npm (`installed_recipe`) | Managed installation supported in console; automated execution adapter not yet wired. | [OpenCode](https://opencode.ai/docs/) · [Copilot](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) · [Cline](https://github.com/cline/cline/blob/main/apps/cli/README.md) · [Crush](https://github.com/charmbracelet/crush) |
| **Kimi / Qoder / Cursor / Kiro / Goose / Aider / Continue / Mistral Vibe** | `manual_guided` | Official guidance provided; installable with [Server AI Assistance](local-ai-setup.md#server-ai-cli-installation). | [Kimi](https://github.com/MoonshotAI/kimi-code) · [Qoder](https://docs.qoder.com/zh/cli/installation) · [Cursor](https://cursor.com/docs/cli/overview) · [Kiro](https://kiro.dev/docs/getting-started/installation/) · [Goose](https://github.com/aaif-goose/goose) · [Aider](https://aider.chat/docs/install.html) · [Continue](https://docs.continue.dev/cli/quickstart) · [Mistral](https://docs.mistral.ai/getting-started/quickstarts/vibe-code/install-cli) |
| **iFlow CLI / OpenHands CLI (legacy)** | `not_compatible` | iFlow requires `≥4 GiB` RAM (exceeds 2 GiB workshop baseline); legacy OpenHands CLI is deprecated. | [iFlow](https://platform.iflow.cn/cli/quickstart) · [OpenHands](https://github.com/OpenHands/docs/blob/main/openhands/usage/cli/quick-start.mdx) |

---

## 4. Mainland China Agent CLI Auth Notes

- **CodeBuddy Code (CN)**: Personal API Keys are issued at [copilot.tencent.com/profile/](https://copilot.tencent.com/profile/) with `CODEBUDDY_API_KEY` and `CODEBUDDY_INTERNET_ENVIRONMENT=internal` ([IAM docs](https://www.codebuddy.cn/docs/cli/iam)). Web QR login runs under the `harmony-ai` Linux user through the local gateway (`CODEBUDDY_GATEWAY_PASSWORD`).
- **Qwen Code (CN)**: Legacy Qwen OAuth is retired; configure Qianwen Standard API Key (`https://maas.qianwenaiapi.com/compatible-mode/v1`) or Token Plan (`https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`) under **Models & API Keys** in the console.
