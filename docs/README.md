# 项目文档导航

<p><strong>简体中文</strong> · <a href="en/README.md">English</a></p>

> [!NOTE]
> 长庚开物（HesperCraft）的文档按使用场景整理为 **11 篇核心指南**，覆盖从零部署、手机日常体验、AI 连续创作、作品收录到源码开发的完整链路。
>
> - **第一次接触本项目** → 先看 [项目概览](overview.md)，再走 [首次部署与手机接入](workshop-setup.md)
> - **手机已连上工作室** → 直接打开 [手机使用指南（图文）](user-guide.md)
> - **准备分享自己的作品** → 查看 [作品发布与目录收录指南](app-submission.md)

---

## 一、上手与搭建工作室

| 文档 | 适用人群 | 核心内容 |
| :--- | :--- | :--- |
| **[overview.md](overview.md)** | 所有读者 | **项目概览、目录结构与公开范围**：一页看懂快递员、个人工作室与公开目录如何配合，以及源码模块划分与公私边界。 |
| **[workshop-setup.md](workshop-setup.md)** | 首次部署与所有用户 | **Linux 命令行安装 + 统一初始化与手机接入指南（图文）**：包含服务器命令行安装，以及所有安装方式共用的六步初始化与快递员首装配对。 |
| **[setup-windows.md](setup-windows.md)** | Windows 图形界面用户 | **Windows 图形安装助手指南（图文）**：本机双击助手自动上传工具包并完成服务器安装。 |
| **[local-ai-setup.md](local-ai-setup.md)** | 使用本机 / 服务器 AI 的开发者 | **用 AI 助手部署与 MCP 接入指南（图文）**：一句指令让 AI 检查并部署工作室，以及上线后接入 MCP 排查任务。 |

---

## 二、手机端使用与 AI 创作

| 文档 | 适用人群 | 核心内容 |
| :--- | :--- | :--- |
| **[user-guide.md](user-guide.md)** | 手机端日常使用者 | **手机使用指南（图文）**：发现作品、一键编译安装、用 AI 动手做应用、管理收藏与更新，以及向社区分享作品。 |
| **[assistant-guide.md](assistant-guide.md)** | AI 创作与多工程用户 | **工厂助手：连续对话与多工程隔离**：原生会话连续交流、三种操作权限模式，以及单对话协调多个独立应用工程。 |
| **[external-projects.md](external-projects.md)** | 开源仓库体验与贡献者 | **外部开源项目与代码托管同步**：添加外部开源仓库并隔离构建装机，连接 GitCode / GitHub / Gitee 账号同步源码或提建议。 |

---

## 三、工作室管理、作品收录与开发参考

| 文档 | 适用人群 | 核心内容 |
| :--- | :--- | :--- |
| **[workshop-console.md](workshop-console.md)** | 工作室管理员 | **工作室管理台与离线通知**：管理台各页面说明、统一模型服务、华为云码道（CodeArts）配置，以及华为 Push 测试通知开通。 |
| **[app-submission.md](app-submission.md)** | 作品作者 | **作品发布与目录收录指南**：首次收录与撤回收录的申请步骤，以及公开目录 `apps/catalog.json` 的读取与缓存机制。 |
| **[linux-operations.md](linux-operations.md)** | Linux 运维与离线环境 | **Linux 工作室底层安装、AI 容器与 CLI 参考**：制包、离线安装、受控升级、AI 容器镜像（OCI）及 21 款云端 CLI 支持边界。 |
| **[development.md](development.md)** | 项目贡献者 | **本地开发、工作区配置与开源发布规范**：工作区检查、独立运行目录客户端、环境变量、公开清单导出与安全反馈规范。 |

---

## 四、各源码模块说明（`src/public/`）

| 模块 | 文档入口 |
| :--- | :--- |
| **手机客户端（Courier）** | [Courier 手机客户端](../src/public/courier/README.md) · [应用图标母版说明](../src/public/courier/assets/branding/README.md) |
| **控制面与首接（Control Plane）** | [Control 自有工作室控制面](../src/public/control-plane/README.md) · [首次手机 VPN 接入](../src/public/control-plane/first-connect/README.md) |
| **执行与通知（Foreman）** | [Foreman 任务与会话执行服务](../src/public/foreman/README.md) · [远程通知发送模块](../src/public/foreman/src/notifications/README.md) |
| **加密中继（Relay）** | [Relay TLS 连接与设备通道中继](../src/public/relay/README.md) |
| **构建与交付（Delivery）** | [Delivery 构建、签名与设备交付工具](../src/public/delivery/README.md) |
| **目录与沙箱（Catalog）** | [Catalog 目录客户端与个人项目能力](../src/public/catalog/README.md) · [本地隔离构建镜像配方](../src/public/catalog/sandbox/README.md) |
| **开发工具与示例（Devtools / Examples）** | [Devtools 开发检查与集成测试](../src/public/devtools/README.md) · [验证示例工程](../src/public/examples/README.md) · [开发者与 AI 协作约定](../src/public/devtools/release/developer-instructions.md) |
