# 用服务器上的 AI CLI 部署工作室

> [!NOTE]
> 在目标服务器终端启动你已有的 AI CLI，就能让它先只读检查本机环境、制定方案，再在你确认后协助安装并验证入口。工作室上线后，电脑上的 AI 还可以通过 **HTTP MCP** 接入排查任务；手机里的「工厂助手」则使用工作室配置的云端 AI。

---

## 一、复制给服务器 AI CLI 的部署指令

> **`操作位置`**　🖥️ 目标服务器终端（运行你已有的 AI CLI）

直接发送下面这段指令：

```text
请阅读 docs/local-ai-setup.md 和 docs/workshop-setup.md，在当前服务器本机做只读检查。优先复用我已有的服务器、域名、证书、反向代理和 AI CLI。告诉我哪些可用、还需补哪些依赖、计划改哪些服务或站点。我确认方案后，再帮我执行安装并从客户端验证。
```

<details>
<summary><strong>🤖 供协助部署的 AI CLI 参考：服务器检查与安装细节</strong></summary>

<br>

#### 1. 在服务器本机只读检查
在平时运行 CLI 的服务器账号下打开终端，先以普通账号执行以下只读命令（若当前处于开发机或沙箱，须标明观察位置，再到目标机复查；账号密码与密钥由用户自行输入）：

```sh
curl -fsSL https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/src/public/control-plane/scripts/install.sh | bash -s -- --inspect
```

#### 2. 盘点已有资源
核对发行版、架构、系统 Python、`systemd`、可用内存与磁盘、已有工作室、监听端口及对应服务，以及现有域名解析、代理位置、证书与续期方式。若 `8765`、`8766`、`7101` 或 `9100` 被其他业务占用，先与用户核对归属。

#### 3. 按能力定方案并请用户确认
- **复用现有反代**：使用手机 HTTPS 地址与独立管理 HTTPS 地址，并确认手机域名的 `TCP 9100` 可直达或透传；
- **由工作室签发证书**：确认 `TCP 80 / 443 / 9443` 及 ACME 条款；
- **openEuler / ARM64**：按缺失项查系统源；`ARM64` 需确认华为 CLT 原生工具可用并选择兼容架构的 AI CLI。

整理一份简短计划（含复用项、缺项、拟改动站点/端口及待真机实测项），详见 [入口和端口对照](workshop-setup.md#materials)。

#### 4. 用户确认后执行安装
准备好官方 CLT 与 `SHA-256`，在 `root` 管理的检出中运行 `setup-from-git.py`（复用代理传 `--origin` 与 `--proxy-origin`；按清单执行用 `setup-node.py --config /root/harmony-install/output/setup-manifest.json --execute`）。保留原清单与身份以便断点续跑；华为登录、AGC 凭据与设备授权由用户本人完成。详见 [安装器说明](../src/public/control-plane/README.md)。

#### 5. 验证实际入口
复用反代时将生成的手机/管理配置分别合入站点，测试无误后重载。逐项验证原站点、手机 HTTPS、管理员受限入口及 Relay `TCP 9100`（`ARM64` 另验无签名样例构建）。打开管理台完成首次改密；此时 `ready: false` 表示后续初始化仍待进行。

#### 6. 复用服务器已有 AI CLI
用已登录 CLI 的原系统账号运行 `--inspect` 查看 `aiCliOnPath`（`root` 的 `PATH` 可能看不到 `nvm` 安装的工具）。若复用已有工具，首次安装可传 `--skip-codearts-bundle`；服务器单独装过码道时，在向导中展开 **`「使用服务器已有工具」`** 点 **`「检查并接入」`**（见 [连接 AI](workshop-setup.md#4-连接-ai)）。

</details>

### 从网页管理台到第一部手机：分工对照

| 阶段 | 🤖 服务器 AI 可以代劳什么 | 👤 需要你亲自完成的操作 |
| :--- | :--- | :--- |
| **首次登录** | 打开管理台地址，核对初始化向导当前进度 | 用初始密码 `666666` 登录并设置新密码 |
| **AGC 签名** | 引导打开「应用签名」，协助解读项目检查结果 | 用自己的华为开发者账号创建 API Client，填入凭据并选定项目；手机配对后再勾选允许登记 |
| **连接云端 AI** | 优先检测已有工具，按需接入或生成安装计划 | 优先验证已有登录，确认测试用量，选定默认工具 |
| **首装快递员并配对** | 检查是否支持生成安装二维码；引导扫码或 USB 首装 | 在手机允许无线调试或 USB 调试；装好后扫描管理台「工作室接入码」，在网页批准并回手机领取连接 |
| **第一次体验** | 对照安装记录排查检查、编译、签名、下载与装机阶段 | 在「发现」页点 **`「安装」`** 试玩，或在「工厂助手」做个五分钟计时器验证开始/暂停/重置 |

> [!TIP]
> 排查时请先记录具体页面与状态文字。遇到 `当前 AI 状态待核对` 或签名 `状态暂不可用`，先点页面上的 **`「重新检查」`** / **`「刷新」`**；手机接入请分别核对「管理授权」「开发连接凭据签发」与「快递员实际连接状态」。详见 [管理台状态图例](workshop-console.md)、[首次部署与手机接入](workshop-setup.md) 与 [手机使用指南](user-guide.md)。

---

## 二、在电脑 AI 中接入工作室（MCP）

> **`操作位置`**　🌐 电脑浏览器 → `工作室管理台 → 连接管理 → MCP 接入`

工作室采用 [MCP 2025-11-25 稳定版 Streamable HTTP 传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。电脑 AI 客户端需支持 HTTP MCP，并允许手动配置 `Authorization: Bearer ...` 请求头。

### 1. 创建并复制连接配置
1. 登录 [工作室管理台](workshop-console.md)，进入 **`连接管理 → MCP 接入`**。
2. 填写客户端名称、选择权限（默认 **`只读`**）与有效期（默认 `30 天`），点击 **`「创建客户端并显示配置」`**。
3. 当场复制完整连接配置，粘贴到电脑 AI 的 MCP 配置入口即可连接。

> [!WARNING]
> **密钥仅在创建响应中显示一次**，切换页签或离开管理台会自动清空，不写入浏览器存储。若遗失，在客户端列表撤销旧凭据并新建即可。

<p align="center">
  <img src="assets/node-console/mcp-create-client.png" width="640" alt="创建 MCP 客户端时选择名称、权限和有效期"><br>
  <sub>图：在「连接管理 → MCP 接入」创建电脑 AI 的只读或管理凭据</sub>
</p>

### 2. 权限范围

| 权限级别 | 开放的工具与能力 |
| :--- | :--- |
| **`只读`**（默认） | `node_overview`、`cli_list`、`cli_jobs`、`model_profiles`、`factory_list`、`factory_detail`、`task_logs`、`service_logs`、`agc_status`、`notification_status`：查询总览、工具作业、脱敏模型配置、应用/会话/任务、阶段与服务日志、AGC 与通知状态。 |
| **`管理`** | 包含全部只读工具，另增 `cli_install_plan`、`cli_install`、`model_activate`、`model_test`、`model_configure`、`cli_authorization_start`、`cli_authorization_status`、`agc_check`、`agc_configure`、`notification_authorization_start`、`notification_authorization_status`、`notification_configure`（变更操作需传 `confirm: true`，模型调用需传 `confirmUsage: true`）。 |

> [!IMPORTANT]
> MCP 使用独立 Bearer 密钥，**不提供**任意 SSH、shell 或 root 文件操作，也**不能**修改管理密码或批准手机授权。不再使用时，在 **`连接管理 → MCP 接入`** 撤销对应客户端即可。

### 3. 常用排查与协作话术

- **排查安装失败**：
  > “请通过只读连接看看最近一次失败的安装任务和阶段日志，告诉我是源码检查、编译、签名、下载还是手机安装哪一步卡住了，以及接下来该怎么处理。”
- **接续未完成的初始化**：
  > “帮我看看工作室总览、AGC 状态、CLI 安装进度和模型配置，列出我还需要去哪个页面补哪一步。”
- **安装新的云端 AI 工具**：
  > “请先给我生成一份华为云码道的固定版本安装计划；等我确认后再执行安装，并在需要填写华为云 AK/SK 或确认模型用量时提醒我。”

---

## 三、请服务器 AI 协助安装 CLI

如果工作室已经运行，希望由服务器上的 AI 协助安装尚未内置一键配方的云端 CLI，可在管理台对应工具页复制指引，或直接参考 [协同安装任务模板](../src/public/control-plane/docs/ai-assisted-cli-installation.md) 与 [云端 CLI 支持边界](linux-operations.md#三云端-cli-安装来源与支持边界)。
