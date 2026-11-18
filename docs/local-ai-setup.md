# 用本地 AI 搭建工作室、接入 MCP 与安装 CLI

如果你电脑上装有能读项目文件、跑终端命令的 AI 助手，可以直接让它通过你电脑上已有的 SSH 连接，帮你到新买的云服务器上拉取代码、安装工作室环境并排查问题。等工作室跑起来之后，电脑上的 AI 助手还可以通过 MCP 接口帮你查看任务状态。手机上的「工厂助手」则使用你在云端工作室里配置的 AI。

---

## 一、复制给本地 AI 的部署指令

在本地 AI 助手中打开本项目，把下面这段话复制给它（填上你的云服务器 SSH 别名和公网地址；使用 SSH 别名可以直接复用你电脑上的密钥配置，不必在聊天里粘贴密码或私钥）：

```text
请协助我在自己的云服务器上部署并初始化长庚开物工作室。
SSH 主机别名：〈我电脑上已能连接的别名〉
工作室固定公网 IPv4 或域名：〈地址〉
华为 Linux Command Line Tools（已有时填写）：〈归档路径和官网 SHA-256〉

请先阅读 docs/local-ai-setup.md 和 docs/workshop-setup.md，通过 SSH 在我的云服务器上克隆官方 Git 仓库并运行源码部署入口。需要我登录华为官网下载编译工具时，请告诉我官网入口和文件要求。
请先以只读方式检查服务器环境，区分这是全新机器、中断待续的安装，还是已经运行的工作室。
权限范围内的只读检查请直接完成；把缺少的材料、需要我确认的目标主机和将要执行的改动一次列清楚。
确认是全新服务器并经我同意后，请执行实际部署、核对每个阶段的结果，并继续引导我完成网页管理台初始化。
涉及输入凭据、登录官网、批准手机授权和确认模型调用用量的步骤由我本人操作，完成后请接着帮我核验。
最后请汇总已就绪项、待我操作项和下次继续的位置。
```

只有纯聊天能力的 AI 助手可以帮你解读报错信息；具备终端执行能力的 AI 助手则可以代劳大部分 SSH 部署步骤。如果让助手协助操作浏览器管理台，遇到登录和填写密钥的环节请由你亲自输入。

### 从电脑到云服务器（部署流程）

1. **确认服务器环境**　通过已有 SSH 连接检查 `/etc/os-release`、`uname -m`、`nproc`、`free -h`、`df -h /` 和 systemd 状态。推荐使用全新 Ubuntu 24.04 LTS（x86_64），至少 2 核 CPU、2 GB 内存、20 GB 可用磁盘，并绑定固定公网 IPv4。首次连接时请通过云厂商控制台核对主机指纹；如果发现机器上已有运行中的工作室服务，则转入状态检查或剩余初始化步骤。
2. **克隆仓库与准备编译工具**　按[首次部署指南](workshop-setup.md#materials)安装基础包，将官方仓库克隆到 `/root/HesperCraft` 并记录提交号。核对华为 Linux Command Line Tools 归档文件及其官网 SHA-256（如需登录华为官网下载，可在电脑下载后传到服务器）。
3. **检查网络与安全组**　查看主机监听端口与防火墙状态，并在云厂商控制台放行所需端口：TCP 80 用于自动签发和续期证书，TCP 443 和 9100 供手机客户端连接，TCP 9443 和 SSH 端口仅对管理员 IP 开放（开启 VPN 首接时另需放行 UDP 500/4500）。详见[安全组规则表](workshop-setup.md)。
4. **生成配置并运行预检**　在服务器的 `/root/HesperCraft` 目录下运行 `setup-from-git.py`，填入实际参数并由用户确认 ACME 证书条款与联系邮箱。脚本会自动打包程序、准备依赖、生成安装清单并完成环境预检。[查看命令与参数](workshop-setup.md#生成配置并安装)
5. **执行安装并验证管理台**　确认预检无误后，在服务器上执行安装命令（若中途因网络等原因中断，修复后用同一条命令即可从断点继续）：

```sh
sudo python3 /root/HesperCraft/src/public/control-plane/scripts/setup-node.py \
  --config /root/harmony-install/output/setup-manifest.json --execute
```

安装完成后，用管理员浏览器打开 `https://你的工作室地址:9443/console/`，确认能够正常打开 HTTPS 登录页面（此时向导尚未走完，安装脚本输出的 `ready: false` 属于正常现象，无需重复运行安装）。

### 从网页管理台到第一部手机

| 阶段 | 本地 AI 可以帮你做什么 | 需要你亲自完成的操作 |
| --- | --- | --- |
| **首次登录** | 打开管理台地址，查看初始化向导当前进度。 | 用初始密码 `666666` 登录并设置新密码，进入初始化向导。 |
| **AGC 签名** | 引导你打开「应用签名」步骤，帮你解读项目检查结果。 | 用自己的华为开发者账号创建 API Client，在管理台填入凭据并选定项目；等手机配对后再勾选允许登记当前手机。 |
| **连接云端 AI** | 查看可用 AI 工具列表，生成固定版本安装计划并跟踪安装进度（首推华为云码道 CodeArts CLI，也可选 CodeBuddy CLI）。 | 在管理台填入码道 AK/SK 或完成 CodeBuddy 官网扫码登录，确认模型测试用量并将验证通过的配置设为当前工具。 |
| **手机首装与配对** | 根据当前环境引导你在手机上通过首接页面安装，或在电脑上用 DevEco Studio 经 USB 完成首次安装。 | 在手机上确认开启开发者选项与调试授权；打开快递员扫描工作室接入码，在网页管理台批准自己的手机并回手机领取连接。 |
| **第一次体验** | 对照安装记录帮你查看检查、编译、签名、下载和装机各阶段状态。 | 在「发现」页挑一个作品点「安装」并打开试玩；或者在「工厂助手」里做个五分钟计时器，试试开始、暂停和重置。 |

详细图文步骤可随时翻看[首次部署与手机接入](workshop-setup.md)和[手机使用指南](user-guide.md)。

---

## 二、在电脑 AI 中接入工作室（MCP）

工作室上线后，可以在管理台的 **连接管理 → MCP 接入** 为电脑上的 AI 客户端创建独立远程连接。工作室采用 [MCP 2025-11-25 稳定版的 Streamable HTTP 传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。电脑客户端须支持 HTTP MCP，并允许手动配置 `Authorization: Bearer ...` 请求头。

### 建立 MCP 连接

1. 登录自己的[工作室管理台](workshop-console.md)（`https://<工作室地址>:9443/console/`），打开“连接管理 → MCP 接入”。填写客户端名称，选择权限和有效期，再点击“创建客户端并显示配置”。默认权限是**只读**，默认有效期为 30 天。
2. 当场复制页面返回的完整连接配置，粘贴到电脑 AI 的 MCP 配置入口。配置结构如下（实际 URL 和密钥以页面返回为准）：

```json
{
  "mcpServers": {
    "hespercraft": {
      "type": "http",
      "url": "https://<自己的工作室地址>:9443/console/api/v1/mcp",
      "headers": {
        "Authorization": "Bearer <仅创建时显示的密钥>"
      }
    }
  }
}
```

3. 在电脑 AI 中连接该 MCP 地址。密钥**只在创建响应中显示一次**；切换设置页签或离开管理台后会自动清空，不写入浏览器存储。丢失时在客户端列表撤销旧凭据并新建即可。

![创建 MCP 客户端时选择名称、权限和有效期](assets/node-console/mcp-create-client.png)

### 权限范围与常用对话示例

| 权限 | 用途 |
|---|---|
| **只读** | `node_overview`、`cli_list`、`cli_jobs`、`model_profiles`、`factory_list`、`factory_detail`、`task_logs`、`service_logs`、`agc_status`、`notification_status`：查询工作室总览、工具及安装作业、脱敏模型配置、应用/会话/业务任务、阶段日志与脱敏服务日志、AGC 和测试通知状态。 |
| **管理** | 包含全部只读工具，另有 `cli_install_plan`、`cli_install`、`model_activate`、`model_test`、`model_configure`、`cli_authorization_start`、`cli_authorization_status`、`agc_check`、`agc_configure`、`notification_authorization_start`、`notification_authorization_status`、`notification_configure`（变更操作需传 `confirm: true`，模型调用需传 `confirmUsage: true`）。 |

- **排查安装失败**：「请通过只读连接看看最近一次失败的安装任务和阶段日志，告诉我是源码检查、编译、签名、下载还是手机安装哪一步卡住了，以及接下来该怎么处理。」
- **接续未走完的初始化**：「帮我看看工作室总览、AGC 状态、CLI 安装进度和模型配置，列出我还需要去哪个页面补哪一步。」
- **安装新的云端 AI 工具**：「请先给我生成一份 CodeBuddy CLI 的固定版本安装计划；等我确认后再执行安装，并在需要官网扫码登录或测试模型时提醒我。」

MCP 使用单独签发的 Bearer 密钥，不提供任意 SSH、shell 或 root 文件操作，也不能修改管理密码或批准手机授权。需要结束接入时，在“连接管理 → MCP 接入”撤销对应客户端即可。

---

## 三、请本地 AI 协助安装云端 CLI

如果工作室已经运行，你希望让本地 AI 协助安装某款尚未内置一键安装配方的云端 CLI，可以在工作室管理台对应工具页复制指引，或直接阅读随控制面提供的[协同安装任务模板](../src/public/control-plane/docs/ai-assisted-cli-installation.md)与[云端 CLI 支持边界](linux-operations.md#三云端-cli-安装来源与支持边界)。
