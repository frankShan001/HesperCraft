# HesperCraft · Mobile User Guide

<p><strong>English</strong> · <a href="../user-guide.md">简体中文</a></p>

> [!NOTE]
> **Try community open-source apps on your physical phone, build your own apps with AI, and share your creations back to the catalog.**  
> This guide assumes your phone is already paired with your Personal Workshop. If you haven't set up your workshop yet, start with one of the deployment guides below.
>
> **Setup Guides**: [Deploy with an AI Assistant](local-ai-setup.md) · [Manual Deployment & First-Time Pairing](workshop-setup.md)

### Quick Navigation

| Step | Topic | Where in Courier |
| :---: | :--- | :--- |
| **1** | [Discover Open-Source Projects](#1-discover-open-source-projects) | `Discover (应用发现)` |
| **2** | [Build, Install & Try Apps](#2-build-install-and-try-apps) | `Discover → App Details (应用详情)` |
| **3** | [Create & Iterate on Your Own Apps](#3-create-and-iterate-on-your-own-apps) | `Factory Assistant (工厂助手) → New Chat` |
| **4** | [Bookmarks, Updates & Install History](#4-bookmarks-updates-and-install-history) | `My Apps (我的应用)` |
| **5** | [Send Feedback & Publish Projects](#5-send-feedback-and-publish-projects) | `App Details → Feedback / Publish & Submit` |
| **6** | [Troubleshoot with Desktop AI](#6-troubleshoot-with-desktop-ai) | `Desktop AI Assistant (MCP)` |

---

## 1. Discover Open-Source Projects

> **`Where`**　Discover (`应用发现`)

1. Looking for a specific project? Tap the search bar and enter its name (for example, *Adventure Wheel* / `冒险大转盘`). Prefer browsing? Tap **Categories** (`应用类型`) or open **Rankings** (`应用榜单`) to explore top starred and installed entries.
2. Swipe horizontally across **Latest Apps** (`最新应用`), or tap **All** (`全部`) for the full catalog. Open any card to inspect gameplay/features, screenshots, author info, and pinned source revision, or visit the author's profile to see their other works.

<p align="center">
  <img src="../assets/user-guide/discover-controls.jpg" width="420" alt="Discover tab showing Categories, Rankings, and Latest Apps → All"><br>
  <sub>Browse by category or tap All (全部) to explore recent catalog additions.</sub>
</p>

---

## 2. Build, Install and Try Apps

> **`Where`**　Discover → App Details (`应用发现 → 应用详情`)

1. Pick the revision you want to try, review the repository URL, project subdirectory, and static inspection summary, and tap **Install** (`安装`). Your Personal Workshop automatically fetches the pinned source commit, compiles it inside an isolated container, and signs it under your Huawei Developer identity.
2. When building and signing finish, follow the prompt to download and install onto your phone (you can tap in anytime to view live stage progress). Once installed, open **My Apps** (`我的应用`) and tap **Open** (`打开`) to launch it!
3. If your network drops mid-way, check the app's **Install History** (`安装记录`) first to see which stage paused and whether the package is already installed on your phone. If it paused while waiting to download or reconnect, simply resume from that existing record once reconnected — no rebuild needed.

**Further Reading**: [External Open-Source Projects & Git Hosting Sync](external-projects.md)

<p align="center">
  <img src="../assets/user-guide/install-action.jpg" width="420" alt="One-tap Install button next to an entry in the Discover list"><br>
  <sub>Tap Install (安装) right from the list to kick off an isolated cloud build.</sub>
</p>

---

## 3. Create and Iterate on Your Own Apps

> **`Where`**　Factory Assistant → New Conversation (`工厂助手 → 新建对话`)

1. Start a new conversation and describe what you want in plain language — e.g., *"Build me a 5-minute focus timer with start, pause, and reset."* Want to tweak colors or add rules? Just keep chatting in the same thread.
2. The chat stream displays live code edits and build progress. As soon as the **Package Ready** (`安装包已就绪`) card appears, tap **Download & Install** (`下载安装`) to test it right on your phone.
3. Want to build v2 a few days later? Open the app from **My Apps**, go to **`More Info & Actions → Modify App`** (`更多信息与操作 → 修改应用`), describe your changes, and tap **Continue with AI** (`交给 AI 继续`). The AI resumes directly inside the original project workspace.

**Further Reading**: [Continuous Conversations, Tool Permissions & Multi-Project Isolation](assistant-guide.md)

<p align="center">
  <img src="../assets/user-guide/create-assistant.jpg" width="420" alt="Describing an app idea in Factory Assistant and tapping Send"><br>
  <sub>Describe your app idea in everyday language inside Factory Assistant and tap Send.</sub>
</p>

---

## 4. Bookmarks, Updates and Install History

> **`Where`**　My Apps (`我的应用`)

1. Filter **My Apps** by **All** (`全部`), **Installed** (`已安装`), or **Bookmarked** (`已收藏`). Tap **`＋`** in the top-right corner to add any external open-source HarmonyOS repository (pick a subdirectory for monorepos; bookmarking doesn't require a commit SHA upfront and won't trigger a build automatically).
2. Bookmarks are keyed by `repository URL + project subdirectory`, so upstream icon or README updates sync on refresh; every inspection, build, and install pins the exact commit SHA in **Install History** (`安装记录`). Upgrades only happen when you explicitly tap update, and removing a bookmark never deletes installed apps or past records.
3. To update the **Courier** client itself, go to **`Settings → App Update`** (`配置管理 → 应用更新`), tap **Check for Updates** (`检查更新`), and install the verified upgrade over your existing identity.

<p align="center">
  <img src="../assets/user-guide/client-update.jpg" width="420" alt="Courier self-update screen showing version and Check for Updates button"><br>
  <sub>Check and upgrade the Courier client itself under Settings → App Update.</sub>
</p>

---

## 5. Send Feedback and Publish Projects

> **`Where`**　App Details → Feedback / Publish & Submit (`应用详情 → 提建议 / 发布与收录`)

1. Have an idea or bug report while trying someone else's app? Tap **Send Feedback** (`提建议`) on its details page, describe reproduction steps or suggestions, preview, and submit an Issue straight to the author's repository.
2. Ready to share an app you built with the community? Open **Publish & Submit** (`发布与收录`) on the app's details page to push clean source code to a public repository and submit an initial listing or withdrawal request — or submit via the web forms on [GitHub Issues](https://github.com/frankShan001/HesperCraft/issues) or [GitCode Issues](https://gitcode.com/shansjl/HesperCraft/issues).
3. Track your submitted feedback and catalog requests anytime under **`My Apps → Feedback & Submissions`** (`我的应用 → 建议与投稿`). Once listed, refresh **Discover** to see your app live!

**Further Reading**: [App Publishing & Catalog Submission Guide](app-submission.md) · [External Projects & Git Hosting Sync](external-projects.md)

<p align="center">
  <img src="../assets/user-guide/share-feedback.jpg" width="420" alt="App details showing source repository link, feedback, and catalog submission options"><br>
  <sub>Inspect the source repository, send feedback, or submit to the public catalog from App Details.</sub>
</p>

---

## 6. Troubleshoot with Desktop AI

> **`Where`**　Desktop AI Assistant

1. Hit a build or install error? Instead of digging through raw logs yourself, ask your desktop AI assistant: *"My phone is connected to my workshop, external app installation failed — please check my read-only workshop MCP connection to see whether source inspection, build, signing, download, or device install failed, and tell me how to fix it."*
2. With a read-only MCP token configured in the Workshop Console, your desktop AI can inspect authorized task and stage logs directly; even without MCP, pasting the stage name and error code shown in Courier lets it pinpoint the fix.

**Further Reading**: [Deploy with an AI Assistant & MCP Integration](local-ai-setup.md)

<p align="center">
  <img src="../assets/user-guide/mcp-client.png" width="640" alt="Creating a read-only MCP credential for a desktop AI assistant in the Workshop Console"><br>
  <sub>Issue a read-only MCP credential under Connections → MCP Access in the Workshop Console.</sub>
</p>

---

> [!NOTE]
> **Screenshot Provenance**: Discover and Install UI crops were captured on a physical phone running HesperCraft 2.2.3; client self-update UI was captured on 2.2.6.
