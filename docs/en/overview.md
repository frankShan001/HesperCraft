# HesperCraft Project Overview

<p><strong>English</strong> · <a href="../overview.md">简体中文</a></p>

> [!NOTE]
> **HesperCraft in One Sentence**  
> Host a **Personal Workshop** on your own Linux cloud server and use **Courier** (`快递员`) on your HarmonyOS phone to discover community open-source projects or build apps with AI — compilation and self-owned developer signing happen in the cloud, and packages install straight onto your physical phone.

```mermaid
flowchart LR
  D["Developer Public Source Repo"] -->|Source & pinned revision| G["GitHub / GitCode Submission Form"]
  G --> C["HesperCraft Catalog Service"]
  C -->|Publishes apps/catalog.json| P["Phone Client: Courier"]
  D -->|Fetches pinned commit| F["Your Personal Workshop (Control / Foreman / Relay / Delivery)"]
  P <-->|AI chat, management & progress| F
  F -->|Isolated build, own-identity signing & install| P
```

---

## 1. Core Components & Security Boundaries

| Component | Responsibility | Security & Privacy Boundary |
| :--- | :--- | :--- |
| **Courier (`快递员`)** | HarmonyOS mobile client featuring four tabs: **Discover** (`应用发现`), **My Apps** (`我的应用`), **Factory Assistant** (`工厂助手`), and **Settings** (`配置管理`). | Runs no heavy builds and stores no cloud private keys on the phone; connects to your workshop over TLS and verifies file hashes and installed versions on device. |
| **Personal Workshop** | Self-hosted server suite running on your Linux machine: `control-plane`, `relay`, `foreman`, `delivery`, and `catalog`. | Your AI accounts, Huawei Developer (AGC) signing credentials, source workspaces, and phone authorizations **stay strictly on your own server** and are never uploaded to any public service. |
| **Public App Catalog (`apps/catalog.json`)** | Aggregates open-source HarmonyOS apps and Atomic Services listed by HesperCraft, including descriptions, pinned commits, licenses, and permission summaries. | Distributed via public read-only Git endpoints; **never hosts pre-built binaries (`HAP`)** and never replaces local inspection or signing on your workshop. |
| **Project Submissions** | Developers submit public source repositories and target revisions via the **Initial Submission** or **Withdrawal** Issue forms (project bugs/suggestions use the **Feedback** form); multi-project repos can list each subdirectory separately. | Only approved catalog metadata is published; the intake service's internal implementation and operating environment remain private. |

---

## 2. Repository Directory Layout & Conventions

All maintained source code lives under `src/` (public repositories contain `src/public/`, while the maintainer's local workspace keeps private modules under `src/private/`). All relative source paths use ASCII-only names.

| Top-Level Path | Purpose | Never Placed Here |
| :--- | :--- | :--- |
| `src/public/` | Public module source code, configuration examples, unit tests, build scripts, and service units | Private credentials, signing private keys, or uncleaned scratch files |
| `apps/` | Public catalog index (`catalog.json`), editorial banners, and catalog documentation | App source archives, build scripts, binaries (`HAP`), or internal runtime data |
| `.github/ISSUE_TEMPLATE/` & `.gitcode/ISSUE_TEMPLATE/` | Declarative Issue forms for initial submissions, withdrawals, and project feedback on GitHub and GitCode | Executable scripts, workflows, or business logic |
| `docs/` | User guides, deployment manuals, and developer references (`docs/en/` for English) | Executable source code or unsanitized runtime logs |

### `src/public/` Modules

| Module | Role |
| :--- | :--- |
| `courier/` | Standalone HarmonyOS phone client project (standard `AppScope`, `entry`, `hvigor`, and `scripts/` build & package-gate scripts). |
| `control-plane/` | Cloud workshop bootstrapper, web management console, managed AI CLI installer, and remote MCP server. |
| `foreman/` | AI session & task orchestrator, isolated studio workspace scheduler, app delivery pipeline, and remote Push notification queue. |
| `relay/` | TLS connection authentication and device debug channel relay between your phone and workshop (`deploy/` holds `systemd` units). |
| `delivery/` | Standard Python package `harmony_delivery` (`pyproject.toml`) for cloud compilation, AGC signing automation, SSH forwarding, and on-device verification. |
| `catalog/` | Public catalog reader, personal bookmarks, GitHub / GitCode / Gitee repository search, and read-only static source inspection. |
| `devtools/` | Workspace layout & link checks, cross-module integration tests, public release exporter, and branding asset generators. |
| `examples/` | Standalone HarmonyOS sample projects (`dice` utility and `signing-demo` signing verification project). |

> [!TIP]
> Unit tests live inside each module's own `tests/` folder; cross-module integration tests belong to `src/public/devtools/`.

---

<a name="public-scope-boundary"></a>

## 3. Public & Private Boundary

> [!IMPORTANT]
> **Clear Separation Between Public Platform & Private Catalog Operations**
> - **Public**: Phone client, Personal Workshop, and developer tools under `src/public/`; public catalog metadata and declarative Issue forms under `apps/`, `.github/ISSUE_TEMPLATE/`, and `.gitcode/ISSUE_TEMPLATE/`.
> - **Independently Private**: The catalog intake service is operated independently by the maintainer; its internal review implementation, workflows, internal reports, and operational state remain private.

Both **Courier** and your **Personal Workshop** run **100% independently** — your workshop includes everything needed to fetch source repositories, run static checks, compile inside isolated containers, and sign with your own Huawei Developer identity, with zero dependency on private intake services. Public files are governed by an explicit file-by-file manifest; see [Local Development & Public Release Policy](development.md) for export and verification commands.
