# HesperCraft Documentation Hub

<p><strong>English</strong> · <a href="../README.md">简体中文</a></p>

> [!NOTE]
> HesperCraft (`长庚开物`) documentation is organized into **11 core guides** by workflow — covering zero-to-one server deployment, daily mobile usage, continuous AI app creation, catalog submission, and source development.
>
> - **New to HesperCraft?** → Start with [Project Overview](overview.md), then follow [First-Time Deployment & Phone Pairing](workshop-setup.md)
> - **Phone already paired with your workshop?** → Jump straight to the [Mobile User Guide (Illustrated)](user-guide.md)
> - **Ready to share an app you built?** → Read [App Publishing & Catalog Submission](app-submission.md)

---

## 1. Getting Started & Setting Up Your Workshop

| Guide | Audience | Highlights |
| :--- | :--- | :--- |
| **[overview.md](overview.md)** | Everyone | **Project Overview, Directory Layout & Public Scope**: How Courier, your Personal Workshop, and the Public Catalog fit together, plus module boundaries and privacy guarantees. |
| **[workshop-setup.md](workshop-setup.md)** | First-time & all users | **Linux CLI Installation + Unified 6-Step Onboarding & Phone Pairing (Illustrated)**: Server installation, AGC signing setup, AI connection, and first-time Courier install & pairing. |
| **[setup-windows.md](setup-windows.md)** | Windows desktop users | **Windows GUI Installer Guide (Illustrated)**: Double-click launcher that uploads the HarmonyOS toolchain and runs server installation over SSH. |
| **[local-ai-setup.md](local-ai-setup.md)** | AI-assisted developers | **Deploy with an AI Assistant & MCP Integration (Illustrated)**: One-prompt read-only inspection and deployment, plus read-only/admin MCP setup for troubleshooting logs. |

---

## 2. Mobile Usage & AI App Creation

| Guide | Audience | Highlights |
| :--- | :--- | :--- |
| **[user-guide.md](user-guide.md)** | Daily phone users | **Mobile User Guide (Illustrated)**: Discover projects, one-tap cloud build & install, create and iterate on apps with AI, manage bookmarks/updates, and share feedback. |
| **[assistant-guide.md](assistant-guide.md)** | AI creators & power users | **Factory Assistant: Continuous Sessions & Multi-Project Isolation**: Native CLI sessions, three tool permission modes, disconnect recovery, and multi-project container isolation. |
| **[external-projects.md](external-projects.md)** | Open-source explorers & contributors | **External Open-Source Projects & Git Hosting Sync**: Static inspection and isolated builds for third-party repos, error code reference, and GitHub / GitCode / Gitee PAT sync. |

---

## 3. Workshop Administration, Catalog Submissions & Development

| Guide | Audience | Highlights |
| :--- | :--- | :--- |
| **[workshop-console.md](workshop-console.md)** | Workshop administrators | **Workshop Console & Offline Push Notifications**: Console tabs, unified model service & API keys, Huawei Cloud CodeArts setup, session recovery, and Huawei Push test notifications. |
| **[app-submission.md](app-submission.md)** | App authors | **App Publishing & Catalog Submission Guide**: How to submit or withdraw projects via GitHub / GitCode Issue forms or Courier, and how `apps/catalog.json` works. |
| **[linux-operations.md](linux-operations.md)** | Linux ops & air-gapped environments | **Linux Low-Level Packaging, AI Runtime Containers & CLI Reference**: Release archiving, air-gapped bootstrap, controlled upgrades, OCI image builds, and 21 cloud AI CLI boundaries. |
| **[development.md](development.md)** | Contributors & fork maintainers | **Local Development, Workspace Configuration & Public Release Policy**: Workspace tests, standalone Catalog CLI, environment variables, `public-files.json` export, and security reporting. |

---

## 4. Source Module References (`src/public/`, Chinese)

| Module | Entry Docs |
| :--- | :--- |
| **Phone Client (Courier)** | [Courier HarmonyOS Client](../../src/public/courier/README.md) · [App Icon Master Artwork](../../src/public/courier/assets/branding/README.md) |
| **Control Plane & First-Connect** | [Control Plane](../../src/public/control-plane/README.md) · [First-Connect Mobile VPN](../../src/public/control-plane/first-connect/README.md) |
| **Execution & Notifications (Foreman)** | [Foreman Session & Task Service](../../src/public/foreman/README.md) · [Remote Push Sender](../../src/public/foreman/src/notifications/README.md) |
| **Encrypted Tunnel Relay (Relay)** | [Relay TLS & Device Channel](../../src/public/relay/README.md) |
| **Build & Device Delivery (Delivery)** | [Delivery Build, Signing & Device Tools](../../src/public/delivery/README.md) |
| **Catalog & Build Sandbox (Catalog)** | [Catalog Client & Source Inspector](../../src/public/catalog/README.md) · [Isolated Build Sandbox Recipe](../../src/public/catalog/sandbox/README.md) |
| **Devtools & Examples** | [Devtools Checks & Integration Tests](../../src/public/devtools/README.md) · [Verification Example Apps](../../src/public/examples/README.md) · [Developer & AI Collaboration Rules](../../src/public/devtools/release/developer-instructions.md) |
