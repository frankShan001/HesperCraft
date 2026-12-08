# Local Development, Workspace Configuration & Public Release Policy

<p><strong>English</strong> · <a href="../development.md">简体中文</a></p>

> [!NOTE]
> This guide is intended for developers customizing, testing, or debugging HesperCraft locally — covering workspace checks, standalone Catalog CLI usage, environment variables, explicit public manifest export, and security disclosure rules. If you simply want to deploy a Personal Workshop, start with [First-Time Deployment & Phone Pairing](workshop-setup.md).

---

## 1. Running Workspace Checks & Module Development

From the repository root (requires **`Node.js 24`**, npm, and Python; `Node.js 24` runs native TypeScript model tests directly):

```powershell
npm --prefix src/public install
npm --prefix src/public test
npm --prefix src/public run check
node src/public/devtools/scripts/onboarding/doctor.cjs
```

| Command | Purpose |
| :--- | :--- |
| `npm --prefix src/public test` | Runs default cross-module integration tests orchestrated by `src/public/devtools/` (generates ephemeral TLS certificates, starts local Relay & Foreman, and simulates phone pairing, revocation, targeted routing, persistent tasks, and binary proxying using build/deploy test doubles — no cloud server or physical phone required). Install `src/public/relay/scripts/requirements.txt` first for Python tests. |
| `npm --prefix src/public run check` | Enforces directory layout rules, ASCII-only source paths, public/private module isolation, JS syntax, and local Markdown link validity. |
| `node .../onboarding/doctor.cjs` | Read-only check of local config files and directory permissions without network calls or background daemons. |

### Module Entry Points

| Area | Path & Common Commands |
| :--- | :--- |
| **Phone client UI & tunnel** | Open `src/public/courier/` in DevEco Studio; CLI build on Windows: `cmd /c src\public\courier\scripts\build.bat` |
| **TLS connection & device relay** | `src/public/relay/`; start: `npm --prefix src/public/relay start` |
| **AI session orchestration & tasks** | `src/public/foreman/`; start: `npm --prefix src/public/foreman start` |
| **Build, signing & device delivery** | `src/public/delivery/` (Python package `harmony_delivery`; virtual environment recommended — see [Delivery README](../../src/public/delivery/README.md)) |
| **Catalog client & source inspector** | `src/public/catalog/` (standalone usage below or [Catalog README](../../src/public/catalog/README.md)) |
| **Workshop console & installers** | `src/public/control-plane/` ([Control Plane README](../../src/public/control-plane/README.md)) |
| **Checks, integration tests & logos** | `src/public/devtools/` ([Devtools README](../../src/public/devtools/README.md)) |
| **Standalone example HarmonyOS apps** | Open `src/public/examples/dice/` or `src/public/examples/signing-demo/` in DevEco Studio |

<details>
<summary><strong>💻 Standalone Mode: Run the Catalog Client Locally Without a Server</strong></summary>

<br>

You can query the public catalog and manage personal project bookmarks locally without deploying a cloud server:

```powershell
npm ci --prefix src/public/catalog --ignore-scripts --workspaces=false
```

Create a local JSON config file (e.g., `D:/hespercraft/catalog-client.json`) with an absolute `directory` path (optionally add an HTTPS `centerUrl` or local `centerFile`):

```json
{
  "directory": "D:/hespercraft/catalog-state",
  "ownerId": "my-owner",
  "deviceId": "my-device"
}
```

Query entries:

```powershell
npm --prefix src/public/catalog start -- --config D:/hespercraft/catalog-client.json catalog.list
npm --prefix src/public/catalog start -- --config D:/hespercraft/catalog-client.json projects.list
```

</details>

---

## 2. Workspace Environment Variables & HarmonyOS Project Setup

### 2.1 Local Configuration (`local/config/factory.env`)

Private local settings live in `local/config/factory.env` (git-ignored). Bootstrap from the example template:

```powershell
New-Item -ItemType Directory -Path local/config -Force | Out-Null
if (-not (Test-Path local/config/factory.env)) {
    Copy-Item src/public/devtools/config/factory.env.example local/config/factory.env
}
```

> [!TIP]
> Foreman reads engine settings from `FACTORY_ENV_FILE`, while Delivery checks `FACTORY_DELIVERY_ENV_FILE`, `FACTORY_ENV_FILE`, or default paths. Keep them separate whenever Foreman dispatches SSH deliveries.

<details open>
<summary><strong>⚙️ Environment Variable Reference</strong></summary>

<br>

| Variable | Description |
| :--- | :--- |
| `FACTORY_PAIRING_FILE` | Path to Foreman's private pairing state file (TLS trust & credentials) |
| `FACTORY_TASK_DIR`, `PIPELINE_CONFIG_FILE` | Persistent task directory and pipeline config path (`local/jobs/` and `local/config/pipeline.json` by default) |
| `REG_PORT`, `PROXY_PORT` | Relay external TLS port (default `9100`) and loopback device proxy port (default `7101`) |
| `TLS_CERT_FILE`, `TLS_KEY_FILE`, `RELAY_STATE_FILE` | Relay TLS certificate, private key, and pairing registry state file |
| `AI_PROVIDER`, `AI_TIMEOUT` | Engine mode (`Echo` / `CLI` / `API`) and timeout in ms (`100–3600000`) |
| `AI_INPUT_MODE` | CLI prompt transport: `argument` (default) or `stdin` (`≤ 128 KiB` UTF-8) |
| `AI_EXECUTABLE`, `AI_ARGS_JSON`, `AI_WORKSPACE_DIR` | CLI binary path, JSON string array of fixed args, and working directory (`shell: false`) |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Endpoint, key, and model ID for `API` provider mode |
| `SERVER_HOST`, `SERVER_PORT`, `SERVER_USER`, `SERVER_PW` | SSH target parameters for Delivery |
| `SERVER_KNOWN_HOSTS`, `SERVER_HOST_KEY_SHA256` | Persistent TOFU `known_hosts` path (rejects host key drift) and optional pinned `SHA256:...` fingerprint |
| `SIGNING_DIR` | Cloud build signing material directory (defaults to `~/.ohos/config`) |

</details>

On fresh Linux workshops, bootstrap also writes `packageDelivery` (`/var/lib/harmony-node/packages`, `nodeId`, and `origin`) into `pipeline.json` so Foreman writes signed packages and Control Plane serves per-package Bearer-authenticated HTTPS downloads ([Linux Low-Level Reference](linux-operations.md)).

### 2.2 HarmonyOS Project Profiles

`src/public/courier/` and `src/public/examples/*` each read a local git-ignored `build-profile.json5` containing private signing configs; copy `build-profile.example.json5` to get started on a new machine. SDK location is resolved via `local.properties` or `DEVECO_HOME`.

> [!WARNING]
> Store all signing certificates, `.p7b` profiles, and private keys under `local/signing/` or git-ignored local configs — **never** place them in public example templates or commit them to Git.

---

## 3. Public File Manifest & Clean Release Export

[`src/public/devtools/release/public-files.json`](../../src/public/devtools/release/public-files.json) is the single authoritative allowlist of files permitted in public releases ([scope boundary](overview.md#public-scope-boundary)). Every newly added public source file or document must be explicitly listed there.

```powershell
# Verify default catalog feed resolution & offline cache fallback
node --test src/public/devtools/tests/catalog-source.test.cjs

# Validate manifest entries, symlink/file invariants, and internal Markdown links (offline)
node src/public/devtools/scripts/export-public.cjs --check

# Export a clean public source tree to a brand-new absolute directory
node src/public/devtools/scripts/export-public.cjs --output D:/releases/hespercraft-source
```

The exporter copies only allowlisted paths, replaces the development root `AGENTS.md` with the public [Developer & AI Collaboration Rules](../../src/public/devtools/release/developer-instructions.md), writes per-file `SHA-256` records to `PUBLIC-MANIFEST.json`, and blocks internal dated notes, handoff logs, historical acceptance artifacts, and retired migration scripts.

---

## 4. Fork Attribution & Security Vulnerability Disclosure

Original public source code in HesperCraft is licensed under the [Apache License 2.0](../../LICENSE). When redistributing modified code, include the license, retain applicable notices, and note changed files. When publishing a derivative edition, follow the [official attribution convention](../../README.en.md#license-and-official-maintenance) using your own distribution name and citing the upstream HesperCraft repository and version/commit.

External pull requests to platform core code are not open at this time. To share a HarmonyOS app or Atomic Service you built, submit via the [App Publishing & Catalog Submission Guide](app-submission.md).

> [!CAUTION]
> **Responsible Security Reporting**  
> If you discover a potential security vulnerability, contact the maintainer first to arrange a private disclosure channel — **never post directly exploitable payloads in public Issues**, and never attach live credentials, private keys, pairing files, signing certificates, or raw packet captures.  
> Remember: building an external open-source repository executes its build scripts (such as `hvigorfile`). A Personal Workshop is designed **exclusively for its owner and explicitly approved personal devices** and must never be exposed as an open multi-tenant public build service.
