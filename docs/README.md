# 项目文档导航

长庚开物（HesperCraft）的文档按使用场景精简为以下 **10 篇核心指南**，涵盖从首次部署、手机日常体验、AI 连续创作、作品分享收录到源码开发的全部内容：

## 一、上手与搭建工作室

| 文档 | 内容说明 |
|---|---|
| **[overview.md](overview.md)** | **项目概览、目录结构与公开范围**：一页了解快递员、个人工作室与公共目录如何配合，以及源码模块划分与公私边界。 |
| **[workshop-setup.md](workshop-setup.md)** | **首次部署与手机接入指南**：从零在云服务器安装工作室、配置华为开发者（AGC）签名、连接 AI 并配对第一部鸿蒙手机。 |
| **[local-ai-setup.md](local-ai-setup.md)** | **用电脑 AI 协助部署、接入 MCP 与安装 CLI**：把提示词复制给本地 AI 代办 SSH 部署，或通过 MCP 远程排查工作室任务。 |

## 二、手机端使用与 AI 创作

| 文档 | 内容说明 |
|---|---|
| **[user-guide.md](user-guide.md)** | **手机使用指南（图文）**：在手机上发现作品、安装体验、动手做应用、管理收藏与更新，以及向社区分享作品。 |
| **[assistant-guide.md](assistant-guide.md)** | **工厂助手：连续对话与多工程隔离**：与云端 AI 在原生会话中连续交流、管理三种操作权限，以及单对话协调多个独立应用工程。 |
| **[external-projects.md](external-projects.md)** | **外部开源项目与代码托管同步**：添加外部开源仓库并隔离构建装机，连接 GitCode / GitHub / Gitee 账号同步源码或提建议。 |

## 三、工作室管理、作品收录与开发参考

| 文档 | 内容说明 |
|---|---|
| **[workshop-console.md](workshop-console.md)** | **工作室管理台与离线通知**：网页管理台各页面说明、统一模型服务、华为云码道（CodeArts）配置，以及华为 Push 测试通知开通。 |
| **[app-submission.md](app-submission.md)** | **作品发布与目录收录指南**。介绍首次收录、更新收录和撤回收录的申请流程，以及公开目录 `apps/catalog.json` 的读取与缓存机制。 |
| **[linux-operations.md](linux-operations.md)** | **Linux 工作室底层安装、AI 容器与 CLI 参考**：制包、离线安装、受控升级、AI 容器镜像（OCI）以及 21 款云端 CLI 的支持边界。 |
| **[development.md](development.md)** | **本地开发、工作区配置与开源发布规范**：工作区测试检查、独立运行目录客户端、环境变量配置、公开源码清单导出与安全反馈规范。 |

## 四、各源码模块说明（`src/public/`）

- [Courier 手机客户端](../src/public/courier/README.md) · [应用图标母版说明](../src/public/courier/assets/branding/README.md)
- [Control 自有工作室控制面](../src/public/control-plane/README.md) · [首次手机 VPN 接入](../src/public/control-plane/first-connect/README.md)
- [Foreman 任务与会话执行服务](../src/public/foreman/README.md) · [远程通知发送模块](../src/public/foreman/src/notifications/README.md)
- [Relay TLS 连接与设备通道中继](../src/public/relay/README.md)
- [Delivery 构建、签名与设备交付工具](../src/public/delivery/README.md)
- [Catalog 目录客户端与个人项目能力](../src/public/catalog/README.md) · [本地隔离构建镜像配方](../src/public/catalog/sandbox/README.md)
- [Devtools 开发检查与集成测试](../src/public/devtools/README.md) · [验证示例工程](../src/public/examples/README.md) · [开发者与 AI 协作约定](../src/public/devtools/release/developer-instructions.md)
