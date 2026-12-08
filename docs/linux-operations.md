# Linux 工作室底层安装、AI 容器与 CLI 参考

<p><strong>简体中文</strong> · <a href="en/linux-operations.md">English</a></p>

> [!NOTE]
> **面向进阶运维与离线环境**  
> 如果你是从零搭建个人工作室，推荐优先使用 [首次部署与手机接入指南](workshop-setup.md) 或 [服务器 AI 部署指南](local-ai-setup.md)。本文汇总底层制包、离线安装、受控升级、AI 容器镜像（OCI）以及 21 款云端 CLI 的安装来源与支持边界。

---

## 一、工作室制包、离线安装与升级

此发布包用于部署单 owner 管理面、运行源码与独立服务身份：
- 管理服务默认监听本机回环 `127.0.0.1:8765`（私有浏览器）与 `127.0.0.1:8766`（手机 API，端口可配）。
- AI CLI、官方账号、HarmonyOS SDK、签名、Relay、Foreman、HDC 均有独立配置与验证步骤；安装过程**不会**自动安装任何 AI CLI，也**不会**替换现有 Relay / Nginx 服务。
- 推荐系统：`Ubuntu 24.04 LTS (x86_64)`，至少 `2 核 CPU / 2 GB 内存 / 20 GB 磁盘`；安装前请按 [首次部署与手机接入](workshop-setup.md) 配置安全组与防火墙。

### 1. 制包与可信传输

在开发电脑准备 Git、`Node.js 24` 与 npm，在仓库根目录执行（输出目录须为绝对路径）：

```sh
git clone https://gitcode.com/shansjl/HesperCraft.git
cd HesperCraft
npm ci --prefix src/public/delivery --workspaces=false --ignore-scripts --no-audit --no-fund
npm ci --prefix src/public/catalog --workspaces=false --ignore-scripts --no-audit --no-fund
node src/public/control-plane/scripts/package-node.cjs --output-directory "$PWD/local/release"
```

产物为 `harmony-node-*.tar.gz`、`.sha256` 与 `.manifest.json`（含控制面、Foreman、Relay、Delivery 运行源码、工程模板及 Catalog 与锁定 `json5 2.2.3`，**不含** `local/`、签名材料或私人凭据）。通过可信渠道向服务器传输归档、独立 `SHA-256` 值及 `bootstrap-node.py`。

### 2. 预检与执行安装

假设服务器已有 `root` 所有的完整 `Node.js 24` 目录 `/opt/node-v24`（含 `bin/node` 与 `lib/node_modules/npm/bin/npm-cli.js`）：

```sh
# 第一步：只读预检
python3 bootstrap-node.py \
  --archive /tmp/harmony-node-0.2.0-YYYYMMDDTHHMMSSZ.tar.gz \
  --sha256 '<独立取得的64位SHA-256>' \
  --origin 'https://<服务器公网IP>' \
  --browser-origin 'https://<服务器公网IP>:9443' \
  --runtime-bin /opt/node-v24
```

<details>
<summary><strong>📎 可选参数：CLT / 离线 Python wheelhouse / 旧 Lab 签名 CLI</strong></summary>

<br>

- 需要完整 Linux Command Line Tools：追加 `--sdk-home /opt/command-line-tools --java-home /opt/jdk`。
- 离线 Python 依赖：准备与目标架构匹配的 wheelhouse 目录（允许 `harmony-foreman` 遍历读取且不可被他人修改），追加 `--install-dependencies --wheelhouse /absolute/wheels`。
- 仅旧 Lab 官方 CLI 流程需要：追加 `--install-lab-signing-cli --npm-cache /absolute/npm-cache`。

</details>

核对计划无误后，以 `root` 追加 **`--execute`** 执行同一组参数：

```sh
sudo python3 bootstrap-node.py \
  --archive /tmp/harmony-node-0.2.0-YYYYMMDDTHHMMSSZ.tar.gz \
  --sha256 '<独立取得的64位SHA-256>' \
  --origin 'https://<服务器公网IP>' \
  --browser-origin 'https://<服务器公网IP>:9443' \
  --runtime-bin /opt/node-v24 \
  --execute
```

> [!TIP]
> 引导脚本在运行任何包内代码前会逐文件校验 `SHA-256`，随后解包至 `/opt/harmony-factory/node`，创建 `harmony-control`、`harmony-foreman`、`harmony-tools`、`harmony-ai` 四个系统账号以及 `/var/lib/harmony-node/packages` 共享目录。全新工作室初始管理密码为 `666666`，首次登录须改密。

安装后执行回环自检：

```sh
systemctl status harmony-control.service --no-pager
systemctl is-enabled harmony-foreman.service
curl --silent --output /dev/null --write-out '%{http_code}\n' -H 'Host: <服务器公网IP>:9443' http://127.0.0.1:8765/console/
curl --silent --output /dev/null --write-out '%{http_code}\n' -H 'Host: <服务器公网IP>' http://127.0.0.1:8766/console/
```

### 3. 新应用的 AGC 签名准备

新应用默认走 AGC Connect API 准备调试签名：同一工作室与 API Client 下可复用受控调试证书与私钥，但**每个应用仍拥有独立包名、应用记录与调试 Profile**（见 [华为官方关于调试证书复用与 Profile 区分说明](https://developer.huawei.com/consumer/cn/forum/topic/0203200134691581620)）。在管理台保存凭据、选定项目并配对手机后，勾选 **`「允许登记当前已配对手机用于调试签名」`**。

> [!WARNING]
> 若遇 `E_AGC_DEVICE_REGISTRATION_UNCERTAIN`、`E_AGC_UNCERTAIN` 或 `E_AGC_CERT_CREATE_REJECTED`，系统会留存私有请求记录供只读核对，**切勿盲目删除日志、锁文件或密钥强行重发**（证书配额限制见 [华为官方故障说明](https://developer.huawei.com/consumer/cn/doc/doccenter-tools-faq/signature-service-troubleshooting-0001)）。

### 4. 受控源码升级

保留旧包归档及独立摘要，准备新版归档与 `upgrade-node.py`、`bootstrap-node.py`。升级器会校验两包哈希并要求线上 `src/`、`docs/` 与旧包逐字节一致；确认无运行中任务后追加 `--execute`：

```sh
python3 upgrade-node.py \
  --old-archive /absolute/old-harmony-node.tar.gz --old-sha256 '<旧包独立摘要>' \
  --new-archive /absolute/new-harmony-node.tar.gz --new-sha256 '<新包独立摘要>'
```

升级器**仅重启 `harmony-control.service`**，旧源码备份至 `/opt/harmony-factory/node-releases/<旧sourceSHA>/`，不动 `local/`、`/var/lib/`、`/etc/` 下的配对、签名和业务状态。

<details>
<summary><strong>❄️ 离线冷节点：材料预检、离线装机与 Hvigor / SDK 预热</strong></summary>

<br>

#### 1. 冷节点材料预检（只读、不联网）
```sh
python3 cold-init.py check --runtime-bin /opt/node-v24 \
  --java-home /opt/jdk --sdk-home /opt/command-line-tools
python3 cold-init.py verify-artifacts --manifest /root/staging/artifacts.json
```

#### 2. 离线安装 Node、JDK 与 Command Line Tools
```sh
sudo python3 install-runtime.py --manifest /root/staging/runtime.json --target /opt/harmony-runtime
```

#### 3. 离线准备 Hvigor wrapper 与 SDK 预热
当前 CLT 中的 Hvigor 固定使用 `pnpm 10.28.2`。在开发电脑从 [npm 官方页](https://www.npmjs.com/package/pnpm/v/10.28.2) 打包 `pnpm@10.28.2`（固定 `SHA-256`：`afa99b0b4b3d11c1dad2b472f9318ae2c78673829749ded527f89f09071479a7`）并生成 `.lock.json`，传入服务器执行：

```sh
sudo python3 /opt/harmony-factory/node/src/public/control-plane/scripts/hvigor-warmup.py --canary-id <id>
sudo python3 /opt/harmony-factory/node/src/public/control-plane/scripts/hvigor-warmup.py --prepare-foreman
```

</details>

---

## 二、云端工作室 AI CLI 运行镜像（OCI）

`aiRuntime` 采用经可信清单固定归档 `SHA-256` 与 image ID 的 OCI 镜像（核对依据：[Node 官方镜像](https://hub.docker.com/_/node) · [上游 Dockerfile](https://github.com/nodejs/docker-node/blob/main/24/bookworm-slim/Dockerfile)）。镜像内含系统库、`/usr/bin/env`、shell、CA 证书与 Git；受管 CLI 与独立 Node runtime 由 helper 以只读挂载，**镜像内不含账号、密钥、SDK 或签名材料**。

从 Git 部署时，服务器通过 Skopeo 按固定 `linux/amd64` 摘要拉取官方 Node 镜像；离线环境可在开发电脑基于 [`src/public/control-plane/runtime/Dockerfile`](../src/public/control-plane/runtime/Dockerfile) 构建 OCI 归档：

<details>
<summary><strong>🐳 展开离线构建 OCI 镜像与 Podman 无网自检命令</strong></summary>

<br>

```powershell
$baseTag = 'docker.io/library/node:24-bookworm-slim'
docker pull --platform linux/amd64 $baseTag
$baseDigest = docker image inspect --format '{{index .RepoDigests 0}}' $baseTag
New-Item -ItemType Directory -Force local/runtime | Out-Null
$archive = (Join-Path (Resolve-Path local/runtime).Path 'harmony-ai-runtime-linux-amd64.oci.tar')
docker buildx build --platform linux/amd64 `
  --build-arg "NODE_BASE=$baseDigest" `
  --file src/public/control-plane/runtime/Dockerfile `
  --output "type=oci,dest=$archive,name=localhost/harmony-ai-runtime:node24-bookworm" `
  src/public/control-plane/runtime
Get-FileHash -Algorithm SHA256 $archive
```

传至服务器后用 `podman load --input` 导入并无网只读自检：

```sh
podman run --pull=never --rm --network none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --user 1000:1000 \
  localhost/harmony-ai-runtime:node24-bookworm \
  /bin/sh -ec 'test -x /usr/bin/env; test -x /bin/bash; command -v git >/dev/null; node --version'
```

</details>

---

## 三、云端 CLI 安装来源与支持边界

下表记录 `src/public/control-plane/src/tools/` 集成的 **21 个工具候选**。仅通过受管安装并在无网容器内完成 `--version` 验证的工具，才会写入绑定精确版本与不可变镜像 ID 的 `runtimeToolEvidence`：

- **工厂助手连续会话**：**华为云码道（CodeArts）** 通过原生 HTTP/SSE 协议支持连续会话、工具调用与应用制作；**CodeBuddy Code、Qwen Code、Gemini CLI** 提供 ACP 连续会话适配。
- **非交互单次模型调用**：`agent-cli.cjs` 覆盖 CodeBuddy Code、Qwen Code、Codex CLI、Claude Code、Gemini CLI 与 DeepSeek Harness（DSH），码道提供独立连接测试（参考：[Codex exec](https://github.com/openai/codex/blob/main/codex-rs/exec/src/cli.rs) · [Claude Code 无头运行](https://code.claude.com/docs/en/headless) · [Gemini CLI 无头 JSON](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md) / [配置](https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/config/config.ts) · [Qwen Code 无头模式](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)）。

| 工具 | 分发与支持级别 | Linux 条件、认证与接入说明 | 官方来源 |
| :--- | :--- | :--- | :--- |
| **华为云码道 / CodeArts** | 商业；原生离线包（`installed_recipe`） | 固定中国站 `26.11.1` Linux x64 原生包（76,507,661 字节，`SHA-256` `3542be848b3ffe5cf8b02a71e6689d47689f7e2634edcc3d74caed9869bd6615`；`agentkernel` ELF 169,646,208 字节，`SHA-256` `51d763f7b937211c76648096b3c9c6607197cde5f92ff08616bfe844cb3ab299`）。仅提取 ELF，不运行关闭 TLS 验证的包装脚本；探测固定 `JSC_numberOfGCMarkers=1`。支持独立 AK/SK 或统一模型服务（`~/.codeartsdoer/codearts_cli.json`）。 | [安装](https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0005.html) · [授权](https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0026.html) · [命令](https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0034.html) · [自定义模型](https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_00022.html) |
| **CodeBuddy Code** | 商业；npm `@tencent-ai/codebuddy-code`（`installed_recipe`） | Node.js `≥18.20.8`；支持官网扫码授权（本地 Gateway 转发）或统一模型服务。 | [安装](https://www.codebuddy.cn/docs/cli/installation) · [快速开始](https://www.codebuddy.cn/docs/cli/quickstart) |
| **Qwen Code** | 开源；npm `@qwen-code/qwen-code`（`installed_recipe`） | Node.js `22+`；复用统一模型服务或国内千问 API Key（旧 Qwen OAuth 已停用）。 | [快速开始](https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/) · [认证](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/) |
| **Gemini CLI** | 开源；npm `@google/gemini-cli`（`installed_recipe`） | Node.js `20+`；支持 ACP 连续会话与无头 `-p` 调用。 | [安装](https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/installation.mdx) · [认证](https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/authentication.mdx) |
| **Codex CLI** | 开源；npm `@openai/codex`（`installed_recipe`） | Node.js `20+`；支持 `codex exec` 单次调用。 | [CLI 文档](https://learn.chatgpt.com/docs/codex/cli) · [示例](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex) |
| **Claude Code** | 商业；npm `@anthropic-ai/claude-code`（`installed_recipe`） | Node.js `22+`；原生入口当前仅核验 `2.1.318` Linux x64 glibc 可选包；支持 `claude -p`。 | [安装](https://code.claude.com/docs/en/setup) · [无头运行](https://code.claude.com/docs/en/headless) |
| **DeepSeek Harness (DSH)** | 开源 MIT；npm `@deepseek-ai/dsh`（`installed_recipe`） | 固定预览包 `0.2.1-rc.5`、Node.js `≥24.9.0`；通过统一模型服务配置端点与 Key。 | [仓库](https://github.com/deepseek-ai/deepseek-harness/blob/master/README.md) · [headless](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md) |
| **OpenCode / Copilot / Cline / Crush** | npm（`installed_recipe`） | 可在管理台计划并安装受管版本，暂未内置自动执行适配。 | [OpenCode](https://opencode.ai/docs/) · [Copilot](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) · [Cline](https://github.com/cline/cline/blob/main/apps/cli/README.md) · [Crush](https://github.com/charmbracelet/crush) |
| **Kimi / Qoder / Cursor / Kiro / Goose / Aider / Continue / Mistral Vibe** | `manual_guided` | 提供官方指引，可由 [服务器 AI 协助安装](local-ai-setup.md#三请服务器-ai-协助安装-cli)。 | [Kimi](https://github.com/MoonshotAI/kimi-code) · [Qoder](https://docs.qoder.com/zh/cli/installation) · [Cursor](https://cursor.com/docs/cli/overview) · [Kiro](https://kiro.dev/docs/getting-started/installation/) · [Goose](https://github.com/aaif-goose/goose) · [Aider](https://aider.chat/docs/install.html) · [Continue](https://docs.continue.dev/cli/quickstart) · [Mistral](https://docs.mistral.ai/getting-started/quickstarts/vibe-code/install-cli) |
| **iFlow CLI / OpenHands CLI（旧）** | `not_compatible` | iFlow 要求内存 `≥4 GiB`（超出 2 GiB 工作室规格）；OpenHands 旧 CLI 已停止维护。 | [心流](https://platform.iflow.cn/cli/quickstart) · [OpenHands](https://github.com/OpenHands/docs/blob/main/openhands/usage/cli/quick-start.mdx) |

---

## 四、国内 Agent CLI 授权与无头调用参考

- **CodeBuddy Code（中国站）**：官方个人 API Key 页为 [copilot.tencent.com/profile/](https://copilot.tencent.com/profile/)，需配置 `CODEBUDDY_API_KEY` 与 `CODEBUDDY_INTERNET_ENVIRONMENT=internal`（见 [官方 IAM 文档](https://www.codebuddy.cn/docs/cli/iam) · [CLI 参考](https://www.codebuddy.cn/docs/cli/cli-reference)）。采用官网扫码授权时，须在运行 CodeBuddy 的同一 `harmony-ai` 系统身份下经本地 Gateway（携带 `CODEBUDDY_GATEWAY_PASSWORD`）获取 `https://copilot.tencent.com` 一次性链接。
- **Qwen Code（中国站）**：旧 Qwen OAuth 已停用。国内可使用千问 AI 平台 Standard API Key（`https://maas.qianwenaiapi.com/compatible-mode/v1`）或 Token Plan（`https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`），推荐在管理台 **`模型与 API Key`** 统一配置。
