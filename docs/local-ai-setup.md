# 用 AI 助手部署工作室（含 MCP 接入）

<p><strong>简体中文</strong> · <a href="en/local-ai-setup.md">English</a></p>

> [!NOTE]
> **适用场景**：习惯让 AI 助手代劳的开发者（支持**电脑上的本地 AI 助手**，也支持**目标服务器上已有的 AI CLI**）。  
> 本文包含两部分：**第一步让 AI 只读检查并部署工作室**，以及**上线后为电脑 AI 接入 MCP 排查日志**；安装完成后的网页初始化与手机接入，统一共用 [初始化与手机接入指南](workshop-setup.md#2-登录管理台与六步向导)。

---

## 一、让 AI 助手检查环境并部署工作室

> **`操作位置`**　🖥️ 电脑本地 AI 助手（通过 SSH）或 目标服务器上的 AI CLI

### 1. 发送部署指令
直接把下面这段话复制发给你的 AI 助手：

```text
请先查阅 https://gitcode.com/shansjl/HesperCraft 中的 docs/local-ai-setup.md 和 docs/workshop-setup.md，检查我的环境并帮我部署长庚开物工作室；优先复用我已有的服务器、域名、证书、反向代理和 AI 工具，先告诉我还缺哪些准备项以及计划改动哪些配置，等我确认后再执行安装并验证管理台入口。
```

### 2. 核对只读检查结果并确认安装
AI 会先在目标服务器运行只读检查（`install.sh --inspect`），盘点系统规格、已有站点/端口以及还缺的材料（如华为 Linux Command Line Tools 压缩包与 `SHA-256`、证书邮箱）。你核对无误后回复确认，AI 即可代为执行安装并输出管理台访问地址。

<p align="center">
  <img src="assets/workshop-setup/ai-deploy-inspect.png" width="680" alt="AI 助手执行只读检查并列出可复用项与待确认部署方案"><br>
  <sub>图 1：AI 助手先做只读检查，经你确认后再开始安装</sub>
</p>

<p align="center">
  <img src="assets/workshop-setup/interactive-wizard.png" width="680" alt="工作室安装完成后输出管理台访问地址"><br>
  <sub>图 2：安装完成后输出管理台访问地址与初始密码 666666（图中 IP 为示例地址）</sub>
</p>

<details>
<summary><strong>🤖 供协助部署的 AI CLI 参考：服务器检查与安装执行细节</strong></summary>

<br>

#### 1. 在服务器本机只读检查
在平时运行 CLI 的服务器账号下打开终端，先以普通账号运行只读命令（若当前处于开发机或沙箱，须标明观察位置，再到目标机复查；账号密码与密钥由用户自行输入）：

```sh
curl -fsSL https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/src/public/control-plane/scripts/install.sh?ref=v2.2.7 | bash -s -- --inspect
```

#### 2. 盘点已有资源
核对发行版、架构、系统 Python、`systemd`、可用内存与磁盘、已有工作室、监听端口及对应服务，以及现有域名解析、代理位置、证书与续期方式。若 `8765`、`8766`、`7101` 或 `9100` 被其他业务占用，先与用户核对归属。

#### 3. 按能力定方案并请用户确认
- **复用现有反代**：使用手机 HTTPS 地址与独立管理 HTTPS 地址，并确认手机域名的 `TCP 9100` 可直达或透传；
- **由工作室签发证书**：确认 `TCP 80 / 443 / 9443` 及 ACME 条款；
- **openEuler / ARM64**：按缺失项查系统源；`ARM64` 需确认华为 CLT 原生工具可用并选择兼容架构的 AI CLI。

给用户一份简短计划（含复用项、缺项、拟改动站点/端口及待真机实测项），端口对照见 [网络端口说明](workshop-setup.md#materials)。

#### 4. 用户确认后执行安装
准备好官方 CLT 与 `SHA-256`，在 `root` 管理的检出中运行 `setup-from-git.py`（复用代理传 `--origin` 与 `--proxy-origin`；按清单执行用 `setup-node.py --config /root/harmony-install/output/setup-manifest.json --execute`）。保留原清单与身份以便断点续跑；华为登录、AGC 凭据与设备授权由用户本人完成。详见 [安装器说明](../src/public/control-plane/README.md)。

#### 5. 验证实际入口与复用已有 AI CLI
复用反代时将生成的手机/管理配置合入站点，测试无误后重载；逐项核对原站点、手机 HTTPS、管理员受限入口及 Relay `TCP 9100`。若复用服务器已有 AI CLI，用原系统账号跑 `--inspect` 查看 `aiCliOnPath`（`root` 的 `PATH` 可能看不到 `nvm` 工具），首次安装可传 `--skip-codearts-bundle`。

</details>

> [!IMPORTANT]
> **下一步：初始化工作室并安装鸿蒙手机客户端**  
> 拿到管理台地址后，账号改密、AGC 凭据填写与手机授权需要由你本人操作，请直接继续阅读统一的 👉 **[登录管理台、完成六步初始化与手机接入指南](workshop-setup.md#2-登录管理台与六步向导)**。

---

<a name="二在电脑-ai-中接入工作室mcp"></a>

## 二、在电脑 AI 中接入工作室（MCP，可选）

> **`操作位置`**　🌐 电脑浏览器 → `工作室管理台 → 连接管理 → MCP 接入`

工作室上线后，可以为电脑上的 AI 客户端创建只读或受控管理连接（采用 [MCP 2025-11-25 Streamable HTTP 传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)，支持 `Authorization: Bearer ...` 请求头），方便日后直接让电脑 AI 帮你排查构建和安装失败日志。

1. 进入 **`连接管理 → MCP 接入`**，填写客户端名称、选择权限（默认 **`只读`**）和有效期（默认 `30 天`），点击 **`「创建客户端并显示配置」`**。
2. 当场复制完整配置粘贴到电脑 AI 的 MCP 设置中即可。

> [!WARNING]
> **密钥仅在创建响应中显示一次**，切页或离开管理台会自动清空且不写入浏览器存储；遗失时撤销旧客户端重建即可。MCP 不提供任意 SSH、shell 或 root 文件操作，也不能改管理密码或批准手机授权。

<p align="center">
  <img src="assets/node-console/mcp-create-client.png" width="640" alt="创建 MCP 客户端时选择名称、权限和有效期"><br>
  <sub>图 3：为电脑 AI 创建独立的只读 MCP 凭据</sub>
</p>

<details>
<summary><strong>📖 展开查看 MCP 权限工具清单与常用排查话术</strong></summary>

<br>

| 权限级别 | 开放的工具与能力 |
| :--- | :--- |
| **`只读`**（默认） | `node_overview`、`cli_list`、`cli_jobs`、`model_profiles`、`factory_list`、`factory_detail`、`task_logs`、`service_logs`、`agc_status`、`notification_status` |
| **`管理`** | 包含全部只读工具，另增 `cli_install_plan`、`cli_install`、`model_activate`、`model_test`、`model_configure`、`cli_authorization_start`、`cli_authorization_status`、`agc_check`、`agc_configure`、`notification_authorization_start`、`notification_authorization_status`、`notification_configure`（变更需 `confirm: true`，调用需 `confirmUsage: true`） |

- **排查安装失败**：「请通过只读连接看看最近一次失败的安装任务和阶段日志，告诉我是源码检查、编译、签名、下载还是手机安装哪一步卡住了，以及接下来该怎么处理。」
- **接续未完成的初始化**：「帮我看看工作室总览、AGC 状态、CLI 安装进度和模型配置，列出我还需要去哪个页面补哪一步。」

</details>

---

<a name="三请服务器-ai-协助安装-cli"></a>

## 三、请服务器 AI 协助安装其他 CLI

如果工作室已经运行，希望由服务器上的 AI 协助安装尚未内置一键配方的云端 CLI，可在管理台对应工具页复制指引，或直接参考 [协同安装任务模板](../src/public/control-plane/docs/ai-assisted-cli-installation.md) 与 [云端 CLI 支持边界](linux-operations.md#三云端-cli-安装来源与支持边界)。
