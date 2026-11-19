<p align="center">
  <img src="docs/assets/readme/hespercraft-workshop.jpg" width="680" alt="长庚开物 · HesperCraft">
</p>

<h1 align="center"><img src="src/public/courier/AppScope/resources/base/media/app_icon.png" width="40" align="absmiddle" alt="长庚开物图标">&nbsp;&nbsp;长庚开物 · HesperCraft</h1>

<p align="center">把编译与签名放上云端工作室，在鸿蒙真机上随时随地发现、创作并安装开源应用。</p>

<p align="center">
  <a href="apps/catalog.json"><img src="docs/assets/readme/browse.svg" alt="浏览作品目录"></a>
  <a href="docs/local-ai-setup.md"><img src="docs/assets/readme/deploy.svg" alt="用本地 AI 部署"></a>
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
在手机「发现」页浏览长庚开物收录的鸿蒙应用与元服务（如聚会小游戏「冒险大转盘」），或者在「我的应用」手动添加任意 GitCode / GitHub / Gitee 开源仓库。选定版本点**「安装」**，你的工作室会自动完成源码检查、编译、自有身份签名与装机核验，无需再把手机插到电脑上。

<p align="center">
  <img src="docs/assets/readme/discover-home.jpg" width="220" alt="应用发现首页的应用类型、应用榜单和最新应用入口">&nbsp;&nbsp;
  <img src="docs/assets/readme/discover-latest.jpg" width="220" alt="最新应用列表与各作品的安装按钮">&nbsp;&nbsp;
  <img src="docs/assets/readme/discover-search.jpg" width="220" alt="搜索应用页的应用、元服务筛选和安装按钮">
</p>

### 2. 在手机上用 AI 创作并持续改版
打开「工厂助手」用自然语言提需求（例如“做一个五分钟专注计时器，支持开始、暂停和重置”）。工作室里的 AI 会在独立工作区里写代码、跑编译；看到**「安装包已就绪」**就能直接装到手机试玩。想加新功能时，点「修改应用」即可回到原工程接着改，还支持单段对话协调多个独立工程。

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
| **云服务器** | 全新 **Ubuntu 24.04 LTS（x86_64）**，至少 2 核 CPU、2 GB 内存、20 GB 磁盘，带固定公网 IPv4。 |
| **华为开发者账号** | 用于在 AppGallery Connect（AGC）管理应用与调试签名（[创建指南](docs/workshop-setup.md#3-配置自己的华为开发者账号)）。 |
| **鸿蒙手机** | 建议 **HarmonyOS 6.1.1** 或更高版本，用于安装客户端「快递员」并运行作品。 |
| **AI 工具账号** | 首推**华为云码道（CodeArts CLI）**，也支持 **CodeBuddy CLI** 等兼容模型服务（[连接说明](docs/workshop-setup.md#5-连接-ai)）。 |

---

## 快速上手

### 方式一：让本地 AI 助手带路并代劳（推荐）
直接把下面这句话发给你电脑上的 AI 助手（即使你现在还什么都没准备，它也会先帮你盘点还缺什么，再一步步带你配好并代为执行服务器部署）：

```text
请先阅读 docs/local-ai-setup.md 和 docs/workshop-setup.md，带我从零部署并初始化长庚开物工作室；先确认我目前已经准备了哪些条件，再一步步引导我补齐缺少的准备项，并在我确认后通过 SSH 完成服务器部署。
```

### 方式二：手动三步部署

1. **启动一键部署向导**　通过 SSH 以 `root` 登录全新 **Ubuntu 24.04（x86_64）** 云服务器，放行安全组端口（TCP `80 / 443 / 9100 / 9443 / 22`），运行下面这行命令并跟着向导提示完成安装（[详细说明与离线方式](docs/workshop-setup.md#materials)）：
   ```sh
   curl -fsSL https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/src/public/control-plane/scripts/install.sh | bash
   ```
2. **在网页管理台初始化**　安装完成后，打开终端输出的管理台访问链接，使用初始密码 `666666` 登录并设置新密码，跟着六步向导配好 AGC 签名与 AI 工具。[管理台说明](docs/workshop-console.md)

<p align="center">
  <img src="docs/assets/node-console/onboarding-steps.png" width="520" alt="工作室管理台六步初始化向导">
</p>

3. **安装「快递员」并扫码配对**　通过首接页面或电脑 DevEco Studio 将快递员装到手机上，扫码接入你的工作室并在网页点一下批准，即可开始体验或创作。[首装与配对步骤](docs/workshop-setup.md#4-构建并首次安装快递员)

---

## 目录与文档

- **公开源码（`src/public/`）**：`courier/`（鸿蒙手机客户端）、`control-plane/`（工作室管理台与初始化）、`foreman/` & `delivery/`（AI 编排、编译签名与装机）、`relay/`（加密隧道中继）、`catalog/`（目录与源码检查）。
- **本地开发检查**（Node.js 24 + Python）：
  ```sh
  npm ci --prefix src/public && npm --prefix src/public run check
  ```
- **常用文档**：[文档总导航](docs/README.md) · [手机使用指南](docs/user-guide.md) · [连续会话与多工程](docs/assistant-guide.md) · [外部项目与代码托管](docs/external-projects.md) · [收录申请指南](docs/app-submission.md) · [开发与开源规范](docs/development.md)

项目开源许可证尚待最终确认，第三方组件和素材沿用各自许可。[项目概览与公开范围](docs/overview.md)
