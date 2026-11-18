<p align="center">
  <img src="src/public/courier/AppScope/resources/base/media/app_icon.png" width="64" alt="长庚开物手机客户端图标">
</p>

<h1 align="center">长庚开物 · HesperCraft</h1>

<p align="center">发现鸿蒙开源作品、在手机上动手做应用，并把自己的创意分享给社区。</p>

<p align="center">
  <a href="apps/catalog.json"><img src="docs/assets/readme/browse.svg" alt="浏览作品目录"></a>
  <a href="docs/local-ai-setup.md"><img src="docs/assets/readme/deploy.svg" alt="用本地 AI 部署"></a>
  <a href="docs/user-guide.md"><img src="docs/assets/readme/guide.svg" alt="手机使用指南"></a>
</p>

## 在这里可以做什么

- **[体验开源作品](#try-an-app)**　在手机「发现」页浏览长庚开物收录的鸿蒙应用和元服务。哪怕作品还没上架应用市场，你也可以选定源码版本，通过自己的云端工作室编译、签名并装到手机上体验。
- **[随手做个新应用](#create-an-app)**　打开「工厂助手」，直接用自然语言聊你想做的工具或小应用。工作室里的 AI 会帮你写代码、改工程、跑构建，打好包就能直接装到手机上试玩，觉得哪里不顺手还能接着改。
- **[分享你的作品](#share-an-app)**　把源码公开到代码仓库并提交收录申请，其他开发者就能在「发现」页看到你的作品、亲手编译体验，或者去你的仓库提建议、一起完善。

<a name="setup"></a>

## 快速开始

只想看看大家做了什么，随时都可以直接翻阅[作品目录](apps/catalog.json)。如果想把作品装到自己手机上，或者动手创作新应用，需要先搭一台属于你自己的云端工作室。

| 准备项 | 说明 |
| --- | --- |
| 云服务器 | 全新 Ubuntu 24.04 LTS（x86_64），至少 **2 核 CPU、2 GB 内存**、20 GB 可用磁盘，带固定公网 IPv4。 |
| 华为开发者账号 | 用于在 AppGallery Connect（AGC）配置应用与调试签名。还没有账号？可以跟着[账号配置步骤](docs/workshop-setup.md#3-配置自己的华为开发者账号)边看边注册。 |
| 鸿蒙手机 | 安装手机客户端「快递员」并运行你的应用，建议使用 HarmonyOS 6.1.1 或更高版本。 |
| AI 工具账号 | 创作应用首推**华为云码道（CodeArts CLI）**，也推荐 **CodeBuddy CLI**，在工作室管理台里即可连接并测试。[如何连接 AI](docs/workshop-setup.md#5-连接-ai) |

**电脑上有现成的 AI 助手？** 打开[本地 AI 部署指南](docs/local-ai-setup.md)，把开头那段提示词复制给它。它会通过 SSH 帮你到云服务器上拉代码、装环境、做预检；涉及华为官网登录、填写密钥和手机授权时，再由你亲自确认。

**想自己动手部署？** 按下面三步走即可：

1. **在云服务器上安装工作室**　通过 SSH 登录服务器，克隆本仓库，准备好华为 Linux 命令行编译工具，运行部署脚本完成预检与安装。[查看服务器命令](docs/workshop-setup.md#materials)
2. **在网页管理台完成初始化**　用浏览器打开 `https://你的工作室地址:9443/console/`，首次登录后修改默认密码，再跟着页面向导把 AGC 签名项目和 AI 工具配好。[查看管理台说明](docs/workshop-console.md)
3. **安装「快递员」并连上手机**　如果工作室已开启首接引导，可在手机上按页面指引构建并安装快递员；也可以使用电脑上的 DevEco Studio 和 USB 数据线完成首次安装。打开快递员扫描工作室接入码，在管理台点一下批准，手机连上工作室后就能马上开玩。[查看首装与配对步骤](docs/workshop-setup.md#4-构建并首次安装快递员)

<a name="try-an-app"></a>

## 体验一个社区作品

不妨先试一局**「冒险大转盘」**——这是一款适合聚会破冰的鸿蒙元服务，大家可以在手机上轮流抽取真心话或大冒险题目。[查看作品源码](https://gitcode.com/harmony-practice-center/HarmonyOS-AtomSer-AdventureWheel)

1. 在快递员的「发现」页搜索「冒险大转盘」，点进详情页看看玩法介绍和源码版本。
2. 点击「安装」，你的工作室会自动拉取该版本源码、完成编译并用你的开发者身份签名，随后按手机提示安装即可。[外部项目安装说明](docs/external-projects.md)
3. 到「我的应用」里点「打开」，选个模式开局，抽一道题，再点「交给下一位」。玩过之后如果有新点子，随时可以回到作品详情页点「提建议」反馈给作者。

<p><img src="docs/assets/user-guide/install-action.jpg" width="320" alt="快递员发现列表局部，作品行右侧可直接点「安装」"></p>

<a name="create-an-app"></a>

## 做一个自己的应用

打开「工厂助手」新建一段对话，先给它提个马上能看到效果的小需求：

> 帮我做一个五分钟专注计时器。打开就能看到剩余时间，可以开始、暂停，也可以一键重置。

1. 对话界面会实时显示 AI 修改代码和编译的进度。看到「安装包已就绪」后，点「下载安装」。
2. 从「我的应用」打开刚做好的计时器，试试开始倒计时、暂停和重置。「安装记录」里会清楚记下每次装上手机的版本。
3. 想再加个 15 分钟档位？在应用详情里点「修改应用」，把新想法发回原来的对话，AI 就会接着同一个工程继续改。[了解连续对话与改版](docs/assistant-guide.md)

<p align="center">
  <img src="docs/assets/readme/hespercraft-workshop.jpg" width="440" alt="长庚开物角色海报：薄荷色长发的创作者在工作台前用手机和画稿设计应用">
</p>

<a name="share-an-app"></a>

## 分享你的作品

1. **整理好源码仓库**　把可以正常编译的源码推到你有写权限的 GitCode 公开仓库。在 README 里放一张真实运行截图，写明白它能做什么、怎么玩、用到了哪些权限、如何构建，并附上开源许可证。
2. **提交收录申请**　在手机「我的应用 → 应用详情 → 发布与收录」里选择「首次收录」，核对一下仓库地址、工程目录和版本号即可提交；也可以直接在 GitCode 上填写表单。[手机端发布步骤](docs/external-projects.md) · [GitCode 申请表单](https://gitcode.com/shansjl/HesperCraft/issues)
3. **邀请大家试玩交流**　被长庚开物收录后，你的作品就会出现在公开目录里。把作品名和玩法分享给朋友，大家在「发现」页就能找到并安装体验；后续出了新版本，再提交一次「应用更新」即可。[收录与更新指南](docs/app-submission.md)

## 参与项目开发

本项目的公开源码统一放在 `src/public/` 下：
- `courier/`：鸿蒙手机客户端「快递员」工程
- `control-plane/`：云端工作室管理台与初始化工具
- `foreman/` 与 `delivery/`：AI 会话调度、工程构建、签名与装机交付
- `relay/`：手机与工作室之间的加密连接通道
- `catalog/`：作品目录读取、个人收藏与源码静态检查

在仓库根目录下，使用 Node.js 24、npm 和 Python 即可运行本地检查：

```sh
npm ci --prefix src/public
npm --prefix src/public run check
```

[完整文档导航](docs/README.md) · [项目概览与公开范围](docs/overview.md) · [本地开发与配置指南](docs/development.md) · [电脑 AI 接入工作室（MCP）](docs/local-ai-setup.md#二在电脑-ai-中接入工作室mcp) · [工作室管理台与通知](docs/workshop-console.md)

项目开源许可证尚待最终确认，第三方组件和素材沿用各自的许可说明。
