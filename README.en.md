<p align="center">
  <img src="docs/assets/readme/hespercraft-workshop.jpg" width="680" alt="HesperCraft · 长庚开物">
</p>

<h1 align="center"><img src="src/public/courier/AppScope/resources/base/media/app_icon.png" width="40" align="absmiddle" alt="HesperCraft Icon">&nbsp;&nbsp;HesperCraft · 长庚开物</h1>

<p align="center">Move building and signing to your personal cloud workshop — discover, create with AI, and install open-source apps right on a real HarmonyOS phone.</p>

<p align="center">
  <strong>English</strong> · <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="apps/catalog.json"><img src="docs/assets/readme/browse-en.svg" alt="Browse Catalog"></a>
  <a href="docs/en/local-ai-setup.md"><img src="docs/assets/readme/deploy-en.svg" alt="Deploy with AI"></a>
  <a href="docs/en/user-guide.md"><img src="docs/assets/readme/guide-en.svg" alt="Mobile Guide"></a>
</p>

## Why HesperCraft?

Trying out open-source HarmonyOS apps normally forces an awkward trade-off: emulators feel sluggish and disconnected from real touch hardware, while testing on a physical phone means tethering via USB, configuring SDK toolchains, and opening an IDE on your computer every single time.

**What if you could browse and install open-source HarmonyOS source repositories on a physical phone anytime, anywhere — as effortlessly as browsing an app store?**

That is what **HesperCraft** (`长庚开物`) builds for you: host a **Personal Workshop** on your own Linux cloud server and install the **Courier** (`快递员`) client on your HarmonyOS phone. When you spot an open-source project you like, your workshop fetches the pinned source commit, compiles it inside an isolated container, and signs the package with **your own** Huawei Developer identity so your phone can download and install it directly. And when you want to build a custom utility of your own, simply chat with AI on your phone and install the resulting app minutes later.

> **HesperCraft is an open-source app marketplace and personal cloud workshop for HarmonyOS.**

---

## What You Can Do

### 1. Experience Open-Source Projects on a Real Phone Anywhere
Browse curated HarmonyOS apps and Atomic Services on the **Discover** (`应用发现`) tab (such as the party game *Adventure Wheel* / `冒险大转盘`), or add any public GitHub / GitCode / Gitee repository under **My Apps** (`我的应用`). Pick a revision and tap **Install** (`安装`) — your personal workshop runs static source inspection, isolated compilation, self-owned developer signing, and on-device verification without plugging your phone into a computer.

<p align="center">
  <img src="docs/assets/readme/discover-home.jpg" width="220" alt="Discover tab showing categories, rankings, and latest entries">&nbsp;&nbsp;
  <img src="docs/assets/readme/discover-latest.jpg" width="220" alt="Latest open-source apps list with one-tap Install buttons">&nbsp;&nbsp;
  <img src="docs/assets/readme/discover-search.jpg" width="220" alt="Search page filtering apps and Atomic Services">
</p>

### 2. Build and Iterate on Apps with AI from Your Phone
Open **Factory Assistant** (`工厂助手`) and describe what you want in natural language (for example, *"Build a 5-minute focus timer with start, pause, and reset"*). The AI inside your workshop writes ArkTS/ArkUI code and compiles it in an isolated workspace; as soon as the **Package Ready** (`安装包已就绪`) card appears, tap to install and try it on your phone. Want new features later? Tap **Modify App** (`修改应用`) to resume the exact same project context, or coordinate multiple independent app projects within a single conversation.

<p align="center">
  <img src="docs/assets/readme/ai-create.jpg" width="220" alt="Factory Assistant home with new conversation entry">&nbsp;&nbsp;
  <img src="docs/assets/readme/ai-chat.jpg" width="220" alt="Factory Assistant showing Package Ready card and Install button">&nbsp;&nbsp;
  <img src="docs/assets/readme/my-apps.jpg" width="220" alt="My Apps list filtered by installed or bookmarked apps">
</p>

### 3. Publish Your Creations and Submit to the Public Catalog
Push your buildable source code to a public repository where you have write access. From **My Apps**, open your app's details and tap **Publish & Submit** (`发布与收录`), or submit directly through the structured Issue forms on [GitHub Issues](https://github.com/frankShan001/HesperCraft/issues) or [GitCode Issues](https://gitcode.com/shansjl/HesperCraft/issues). Once listed, other developers can discover your project on the **Discover** tab and build it on their own workshops.

<p align="center">
  <img src="docs/assets/readme/share-actions-full.jpg" width="220" alt="App details showing Source & Updates and Publish & Submit entries">&nbsp;&nbsp;
  <img src="docs/assets/readme/share-submission.jpg" width="220" alt="Initial catalog submission status in Courier">
</p>

---

## Prerequisites

| Requirement | Details |
| --- | --- |
| **Linux Cloud Server** | Reuse an existing Linux server, domain, TLS certificate, and reverse proxy, or start fresh (Ubuntu 24.04 x86_64 recommended). Reserve at least **2 vCPUs, 2 GB RAM, and 20 GB free disk**. Your phone needs access to the workshop HTTPS endpoint and Relay (`TCP 9100`). |
| **Huawei Developer Account** | Identity-verified account for managing apps and debug signing in AppGallery Connect (AGC) ([Setup Guide](docs/en/workshop-setup.md#3-configure-your-huawei-developer-account)). |
| **HarmonyOS Phone** | **HarmonyOS 6.1.1** or later recommended for installing **Courier** and running built apps. |
| **AI Tool / Model API** | An AI CLI account or compatible model API key (supports mainstream AI CLIs and OpenAI/Anthropic/Google-compatible endpoints; select and verify inside the onboarding wizard). [Connect AI](docs/en/workshop-setup.md#4-connect-ai) |

---

## Quick Start

> [!TIP]
> **Already using an AI coding assistant?** Let your local AI assistant or server AI CLI read the repository and deploy the workshop for you — it will run a read-only environment check first, list missing materials, and wait for your confirmation before making changes:
> ```text
> Please read the repository https://github.com/frankShan001/HesperCraft and its deployment guides (docs/en/local-ai-setup.md and docs/en/workshop-setup.md). First inspect my current environment and server setup in read-only mode, list any missing prerequisites and your proposed installation plan, and after I confirm, help me deploy and initialize my HesperCraft Personal Workshop.
> ```
> See [Deploy with an AI Assistant & MCP Integration](docs/en/local-ai-setup.md) for full details and post-deployment MCP log diagnostics.

Prefer setting things up yourself? Follow these two steps:

### Step 1: Install Your Cloud Workshop (Pick One)

| Your Scenario | Guide |
| :--- | :--- |
| **Comfortable with Linux / SSH** (fresh server, or existing server reusing Nginx/reverse proxy) | **[Linux Server CLI Installation](docs/en/workshop-setup.md#1-inspect-environment-and-install-the-workshop)** |
| **Windows Desktop User** (prefer a GUI launcher instead of typing SSH/SCP commands manually) | **[Windows GUI Installer Guide](docs/en/setup-windows.md)** |

> Operating in an **air-gapped / restricted intranet**? See [Linux Low-Level & Offline Reference](docs/en/linux-operations.md). Want to **browse the catalog or run tests locally** without a server first? See [Local Development & Catalog CLI](docs/en/development.md).

### Step 2: Initialize the Workshop & Install Courier on Your Phone

Whichever installer you choose, it outputs your **Workshop Console URL** when finished. Open it in a desktop browser, sign in with the initial password `666666`, set your own password, and follow the **6-step onboarding wizard**:

1. **Configure Huawei Developer Account (AGC Signing)** and **Connect AI**;
2. **Install the HarmonyOS client "Courier"** for the first time (via wireless QR-code first-connect, or via DevEco Studio over USB);
3. **Scan the Workshop Pairing QR Code and approve your phone**.

**[Full Illustrated Onboarding & Phone Pairing Guide](docs/en/workshop-setup.md#2-sign-in-to-the-console-and-run-the-6-step-wizard)** · [Workshop Console Guide](docs/en/workshop-console.md) · [Mobile User Guide](docs/en/user-guide.md)

<p align="center">
  <img src="docs/assets/node-console/onboarding-steps.png" width="680" alt="Onboarding wizard step 1 showing console, executor, relay, foreman, and build toolchain checks">
</p>

---

## Repository Layout & Documentation

To check out official release `v2.2.7`, run:

```sh
git clone --branch v2.2.7 https://github.com/frankShan001/HesperCraft.git
```

(Mirror on GitCode: `https://gitcode.com/shansjl/HesperCraft.git`.) Run `git rev-parse HEAD` inside your checkout to view the full commit SHA when reporting issues.

- **Public Source Modules (`src/public/`)**: `courier/` (HarmonyOS phone client), `control-plane/` (workshop web console & installers), `foreman/` & `delivery/` (AI session orchestration, isolated builds, AGC signing & device delivery), `relay/` (TLS tunnel & device channel relay), `catalog/` (public catalog reader & static source inspector).
- **Local Workspace Checks** (requires Node.js 24 + Python):
  ```sh
  npm ci --prefix src/public && npm --prefix src/public run check
  ```
- **Documentation**: [Documentation Hub](docs/en/README.md) · [Mobile User Guide](docs/en/user-guide.md) · [Continuous Sessions & Multi-Project Isolation](docs/en/assistant-guide.md) · [External Projects & Git Hosting Sync](docs/en/external-projects.md) · [App Publishing & Catalog Submission](docs/en/app-submission.md) · [Local Development & Release Policy](docs/en/development.md)

## License and Official Maintenance

Original public source code in HesperCraft is licensed under the [Apache License 2.0](LICENSE). Third-party components, assets, and projects listed in the catalog remain under their respective licenses.

Official releases and the [official app catalog](apps/catalog.json) are maintained at [GitHub (`frankShan001/HesperCraft`)](https://github.com/frankShan001/HesperCraft) and [GitCode (`shansjl/HesperCraft`)](https://gitcode.com/shansjl/HesperCraft). When publishing a derivative distribution, please use your own distribution name, state clearly in your README or release notes that it is derived from HesperCraft, and cite the upstream release tag or commit SHA. If your derivative uses its own app catalog, clearly disclose the catalog source to your users.
