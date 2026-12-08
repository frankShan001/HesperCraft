<p align="center">
  <img src="docs/assets/readme/hespercraft-workshop.jpg" width="680" alt="长庚开物 · HesperCraft">
</p>

<h1 align="center"><img src="src/public/courier/AppScope/resources/base/media/app_icon.png" width="40" align="absmiddle" alt="长庚开物图标">&nbsp;&nbsp;长庚开物 · HesperCraft</h1>

<p align="center">把编译与签名放上云端工作室，在鸿蒙真机上随时随地发现、创作并安装开源应用。</p>

<p align="center">
  <a href="README.en.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="apps/catalog.json"><img src="docs/assets/readme/browse.svg" alt="浏览作品目录"></a>
  <a href="docs/local-ai-setup.md"><img src="docs/assets/readme/deploy.svg" alt="服务器 AI 部署"></a>
  <a href="docs/user-guide.md"><img src="docs/assets/readme/guide.svg" alt="手机使用指南"></a>
</p>

## 为什么做这个项目

想体验别人分享的鸿蒙开源应用，用模拟器性能差、交互割裂；用真机体验，又得把手机连上电脑、配环境、开 IDE 编译安装，十分麻烦。

**有没有办法像逛应用市场一样，真机在手就能随时随地安装体验开源源码？**

长庚开物就是为此而生的：你在自己的云服务器上搭一套**个人工作室**，手机上装好客户端**快递员（Courier）**——发现心仪的开源作品时，工作室在云端自动拉取源码、隔离编译并用你自己的开发者身份签名，手机直接下载安装；想自己做个小工具时，直接在手机上和 AI 聊几句就能出包试玩。

> **长庚开物，就是一个汇聚了鸿蒙开源项目的应用市场。**

---

## 能用来干什么

### 1. 随时随地真机体验开源作品
在手机「发现」页浏览长庚开物收录的鸿蒙应用与元服务（如聚会小游戏「冒险大转盘」），或者在「我的应用」手动添加任意 GitCode / GitHub / Gitee 开源仓库。选定版本点 **安装**，你的工作室会自动完成源码检查、编译、自有身份签名与装机核验，无需再把手机插到电脑上。

<p align="center">
  <img src="docs/assets/readme/discover-home.jpg" width="220" alt="应用发现首页的应用类型、应用榜单和最新应用入口">&nbsp;&nbsp;
  <img src="docs/assets/readme/discover-latest.jpg" width="220" alt="最新应用列表与各作品的安装按钮">&nbsp;&nbsp;
  <img src="docs/assets/readme/discover-search.jpg" width="220" alt="搜索应用页的应用、元服务筛选和安装按钮">
</p>

### 2. 在手机上用 AI 创作并持续改版
打开「工厂助手」用自然语言提需求（例如“做一个五分钟专注计时器，支持开始、暂停和重置”）。工作室里的 AI 会在独立工作区里写代码、跑编译；看到 **安装包已就绪** 就能直接装到手机试玩。想加新功能时，点「修改应用」即可回到原工程接着改，还支持单段对话协调多个独立工程。

<p align="center">
  <img src="docs/assets/readme/ai-create.jpg" width="220" alt="工厂助手首页的新建对话入口">&nbsp;&nbsp;
  <img src="docs/assets/readme/ai-chat.jpg" width="220" alt="工厂助手的安装包已就绪卡片与下载安装按钮">&nbsp;&nbsp;
  <img src="docs/assets/readme/my-apps.jpg" width="220" alt="我的应用列表，可筛选已安装或已收藏的应用">
</p>

### 3. 发布自己的作品并申请收录
把可编译的源码推到你有写权限的 GitCode 公开仓库。在手机「我的应用」打开自己制作的应用详情，点「发布与收录」，核对仓库、工程目录和版本后向长庚开物提交申请。你也可以直接使用 [GitCode 收录申请表单](https://gitcode.com/shansjl/HesperCraft/issues)。收录后，其他开发者就能在「发现」页找到你的作品并编译装机。

<p align="center">
  <img src="docs/assets/readme/share-actions-full.jpg" width="220" alt="演示应用详情页的源码与更新、发布与收录入口">&nbsp;&nbsp;
  <img src="docs/assets/readme/share-submission.jpg" width="220" alt="演示应用的首次收录申请已提交，可刷新查看收录状态">
</p>

---

## 开始前需要准备什么

| 准备项 | 要求说明 |
| --- | --- |
| **云服务器** | 可以复用已有 Linux 服务器、域名、证书和反向代理。建议为工作室预留至少 2 核 CPU、2 GB 内存和 20 GB 可用磁盘。手机需要能连到工作室的 HTTPS 入口和 Relay（TCP 9100）。 |
| **华为开发者账号** | 用于在 AppGallery Connect（AGC）管理应用与调试签名（[创建指南](docs/workshop-setup.md#3-配置自己的华为开发者账号)）。 |
| **鸿蒙手机** | 建议 **HarmonyOS 6.1.1** 或更高版本，用于安装客户端「快递员」并运行作品。 |
| **AI 工具** | 准备可用的 AI 工具账号或模型服务 API Key（支持多种主流 AI CLI 及兼容模型接口，在向导中选择模型并测试）。[连接 AI](docs/workshop-setup.md#4-连接-ai) |

---

## 快速上手

> [!TIP]
> **已经习惯用 AI？** 直接让你的 AI 助手读取完整项目内容，它会先盘点你的环境与缺项，经你确认后带你一步步完成安装与初始化（复制下面这句话发给你的电脑本地 AI 或服务器 AI CLI 即可）：
> ```text
> 请阅读 https://gitcode.com/shansjl/HesperCraft 的完整项目内容与部署文档，先帮我检查当前条件和服务器环境，列出需要准备的材料与安装方案，等我确认后协助我完成长庚开物工作室的部署与初始化。
> ```
> 更多细节与上线后的 MCP 排查见 [用 AI 助手部署（含 MCP 接入）](docs/local-ai-setup.md)。

如果你想自己手动操作，按下面两步完成：

### 第一步：安装云端工作室（二选一）

| 你的场景 | 对应安装指南 |
| :--- | :--- |
| **熟悉 Linux / SSH**（全新服务器，或已有网站想安全复用反代） | 👉 **[Linux 服务器命令行安装](docs/workshop-setup.md#1-检查环境并安装工作室)** |
| **Windows 电脑用户**（习惯图形界面，不想手敲 SSH 命令或手动上传工具包） | 👉 **[Windows 图形安装助手](docs/setup-windows.md)** |

> 处于 **受限/离线内网** 请看 [离线安装参考](docs/linux-operations.md)；暂时**不想搭服务器**、想先在电脑本地浏览目录或跑测试，可看 [本地运行目录客户端](docs/development.md)。

### 第二步：初始化工作室并安装鸿蒙手机客户端

无论采用哪种方式，安装完成后都会给出你的**管理台访问地址**。用浏览器打开后，使用初始密码 `666666` 登录并改密，跟着界面上的六步向导依次完成：

1. **配置华为开发者账号（AGC 签名）** 与 **连接 AI 工具**；
2. **首次安装鸿蒙手机客户端「快递员」**（支持扫码首接安装，也可用电脑 DevEco Studio 通过 USB 安装）；
3. **扫码绑定工作室并批准当前手机**。

👉 **[查看完整图文初始化与手机接入指南](docs/workshop-setup.md#2-登录管理台与六步向导)** · [工作室管理台说明](docs/workshop-console.md) · [手机使用指南](docs/user-guide.md)

<p align="center">
  <img src="docs/assets/node-console/onboarding-steps.png" width="680" alt="初始化向导第一步，显示管理台、执行器、连接服务、执行服务和构建工具的检查结果">
</p>

---

## 目录与文档

获取官方 2.2.7 源码可运行 `git clone --branch v2.2.7 https://gitcode.com/shansjl/HesperCraft.git`。在检出目录运行 `git rev-parse HEAD` 可查看完整提交号，反馈问题时请附上这个值。

- **公开源码（`src/public/`）**：`courier/`（鸿蒙手机客户端）、`control-plane/`（工作室管理台与初始化）、`foreman/` & `delivery/`（AI 编排、编译签名与装机）、`relay/`（加密隧道中继）、`catalog/`（目录与源码检查）。
- **本地开发检查**（Node.js 24 + Python）：
  ```sh
  npm ci --prefix src/public && npm --prefix src/public run check
  ```
- **常用文档**：[文档总导航](docs/README.md) · [手机使用指南](docs/user-guide.md) · [连续会话与多工程](docs/assistant-guide.md) · [外部项目与代码托管](docs/external-projects.md) · [收录申请指南](docs/app-submission.md) · [开发与开源规范](docs/development.md)

## 开源许可与官方维护

HesperCraft 的原创公开源码采用 [Apache License 2.0](LICENSE)。第三方组件、素材和目录收录的作品各自遵循原许可。

GitCode 用户 `shansjl` 维护 HesperCraft 官方版本和[官方作品目录](apps/catalog.json)。发布派生版时，请使用自己的发行名称，在 README 或发布说明中注明源自 [HesperCraft](https://gitcode.com/shansjl/HesperCraft)，并标明所基于的上游版本或提交。若派生版使用自己的作品目录，请向使用者标明目录来源。
