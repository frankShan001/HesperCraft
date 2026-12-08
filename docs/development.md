# 本地开发、工作区配置与开源发布规范

<p><strong>简体中文</strong> · <a href="en/development.md">English</a></p>

> [!NOTE]
> 本文面向参与二次开发或本地调试的开发者，涵盖工作区测试与检查、独立运行目录客户端、环境变量说明、公开白名单导出以及安全报告规范。如果只是想搭建个人云端工作室，请先阅读 [首次部署与手机接入](workshop-setup.md)。

---

## 一、运行工作区检查与按模块开发

在项目根目录使用 PowerShell（需安装 **`Node.js 24`**、npm 与 Python；`Node.js 24` 用于直接运行原生 TypeScript 测试）：

```powershell
npm --prefix src/public install
npm --prefix src/public test
npm --prefix src/public run check
node src/public/devtools/scripts/onboarding/doctor.cjs
```

| 命令 | 作用与特点 |
| :--- | :--- |
| `npm --prefix src/public test` | 运行 `src/public/devtools/` 编排的默认集成测试（自动签发临时证书、拉起本地 TLS Relay 与 Foreman，用模拟手机验证配对、撤销、定向路由、任务持久化与二进制代理；编译与部署用测试替身，无需云服务器或真机）。Python 侧测试需先装 `src/public/relay/scripts/requirements.txt`。 |
| `npm --prefix src/public run check` | 检查两区目录归属、ASCII 源码路径、公私模块隔离、JS 语法及 Markdown 本地链接。 |
| `node .../onboarding/doctor.cjs` | 只读检查本地配置与目录权限，不自动联网或启动后台服务。 |

### 按模块开发入口

| 想修改的部分 | 目录与常用命令 |
| :--- | :--- |
| **手机客户端界面与隧道** | DevEco Studio 打开 `src/public/courier/`；命令行构建：`cmd /c src\public\courier\scripts\build.bat` |
| **TLS 连接与设备中继** | `src/public/relay/`；启动：`npm --prefix src/public/relay start` |
| **AI 会话编排与任务执行** | `src/public/foreman/`；启动：`npm --prefix src/public/foreman start` |
| **工程构建、签名与设备交付** | `src/public/delivery/`（Python 包 `harmony_delivery`，建议使用虚拟环境，见 [Delivery 说明](../src/public/delivery/README.md)） |
| **作品目录客户端与源码检查** | `src/public/catalog/`（独立运行见下方或 [Catalog 说明](../src/public/catalog/README.md)） |
| **工作室管理台与初始化脚本** | `src/public/control-plane/`（见 [Control 说明](../src/public/control-plane/README.md)） |
| **工作区检查、集成测试与图标工具** | `src/public/devtools/`（见 [Devtools 说明](../src/public/devtools/README.md)） |
| **独立示例鸿蒙工程** | DevEco Studio 分别打开 `src/public/examples/dice/` 或 `src/public/examples/signing-demo/` |

<details>
<summary><strong>💻 独立运行：在电脑上单独运行目录客户端（Catalog CLI）</strong></summary>

<br>

无需部署云端工作室，也可在本地直接浏览目录或管理个人项目：

```powershell
npm ci --prefix src/public/catalog --ignore-scripts --workspaces=false
```

新建本地配置文件（例如 `D:/hespercraft/catalog-client.json`），将 `directory` 设为绝对路径（如需拉取公开目录，可加 HTTPS `centerUrl` 或本地 `centerFile`）：

```json
{
  "directory": "D:/hespercraft/catalog-state",
  "ownerId": "my-owner",
  "deviceId": "my-device"
}
```

运行查询命令：

```powershell
npm --prefix src/public/catalog start -- --config D:/hespercraft/catalog-client.json catalog.list
npm --prefix src/public/catalog start -- --config D:/hespercraft/catalog-client.json projects.list
```

</details>

---

## 二、工作区环境变量与工程配置

### 1. 本机工作区配置（`local/config/factory.env`）

本地私有配置保存在 `local/config/factory.env`（已由 `.gitignore` 忽略）。首次使用可从样例复制：

```powershell
New-Item -ItemType Directory -Path local/config -Force | Out-Null
if (-not (Test-Path local/config/factory.env)) {
    Copy-Item src/public/devtools/config/factory.env.example local/config/factory.env
}
```

> [!TIP]
> Foreman 可通过 `FACTORY_ENV_FILE` 指定引擎配置；Delivery 依次读取 `FACTORY_DELIVERY_ENV_FILE`、`FACTORY_ENV_FILE` 或默认路径。当 Foreman 采用 SSH 交付时，建议将两者分开配置。

<details open>
<summary><strong>⚙️ 环境变量速查表</strong></summary>

<br>

| 配置项 | 用途说明 |
| :--- | :--- |
| `FACTORY_PAIRING_FILE` | Foreman 私有配对文件路径（含 TLS 信任与凭据），由进程环境变量指定 |
| `FACTORY_TASK_DIR`、`PIPELINE_CONFIG_FILE` | 任务存储目录与流水线配置路径，默认 `local/jobs/` 与 `local/config/pipeline.json` |
| `REG_PORT`、`PROXY_PORT` | Relay TLS 接入端口（默认 `9100`）与本机设备代理端口（默认 `7101`） |
| `TLS_CERT_FILE`、`TLS_KEY_FILE`、`RELAY_STATE_FILE` | Relay 启动所需证书、私钥与配对状态文件路径 |
| `AI_PROVIDER`、`AI_TIMEOUT` | `Echo / CLI / API` 引擎类型与超时（毫秒，`100–3600000`） |
| `AI_INPUT_MODE` | CLI 输入模式：默认 `argument`；支持标准输入的 CLI 可选 `stdin`（UTF-8 `≤ 128 KiB`） |
| `AI_EXECUTABLE`、`AI_ARGS_JSON`、`AI_WORKSPACE_DIR` | CLI 可执行文件、JSON 字符串数组固定参数及工作目录（`shell: false`） |
| `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL` | API Provider 所需服务参数 |
| `SERVER_HOST`、`SERVER_PORT`、`SERVER_USER`、`SERVER_PW` | Delivery 的 SSH 目标工作室配置 |
| `SERVER_KNOWN_HOSTS`、`SERVER_HOST_KEY_SHA256` | SSH `known_hosts` 路径（持久 TOFU，严拒密钥变更）及可选 `SHA256:...` 指纹固定值 |
| `SIGNING_DIR` | 云构建签名材料目录，默认当前用户 `.ohos/config` |

</details>

全新 Linux 工作室首配脚本还会在 `pipeline.json` 写入 `packageDelivery`（共享目录 `/var/lib/harmony-node/packages`、`nodeId` 与 `origin`），由 Foreman 写包、Control 以单包 Bearer 令牌提供 HTTPS 下载（详见 [Linux 工作室底层参考](linux-operations.md)）。

若单独使用 Delivery 且已通过 USB 或局域网授权 HDC，可手动登记设备：

```powershell
harmony-delivery enroll-device --hdc "C:\path\to\hdc.exe" --target <已授权USB序列号或直连局域网target>
```

### 2. HarmonyOS 工程配置

Courier 与 `src/public/examples/` 示例工程各自使用本机 `build-profile.json5`（含私有签名，已忽略入库）；公开的 `build-profile.example.json5` 不含签名材料，供新环境复制起步。SDK 路径由 `local.properties` 或 `DEVECO_HOME` 确定。

> [!WARNING]
> 本机签名材料应保存在 `local/signing/` 或模块私有目录，**切勿**写入公开模板或提交入库。

---

## 三、公开文件清单与源码导出

公开源码以 [`src/public/devtools/release/public-files.json`](../src/public/devtools/release/public-files.json) 为唯一白名单，逐文件声明允许对外交付的范围（边界原则见 [项目概览](overview.md#公开内容边界说明)）。新增公开源码或文档必须显式加入该清单。

```powershell
# 检查新工作室的目录读取与离线回退
node --test src/public/devtools/tests/catalog-source.test.cjs

# 核对公开清单、文件属性及公开文档内链（不联网、不启动服务）
node src/public/devtools/scripts/export-public.cjs --check

# 导出干净的公开源码副本到全新绝对路径
node src/public/devtools/scripts/export-public.cjs --output D:/releases/hespercraft-source
```

导出器仅复制白名单文件，自动把根目录开发版 `AGENTS.md` 替换为公开的 [开发者与 AI 协作约定](../src/public/devtools/release/developer-instructions.md)，生成含逐文件 `SHA-256` 的 `PUBLIC-MANIFEST.json`，并主动拦截带日期的内部记录、交接文档、历史验收记录和一次性迁移脚本。

---

## 四、贡献准备与安全问题报告

HesperCraft 的原创公开源码采用 [Apache License 2.0](../LICENSE)。分发修改后的源码时，请附上许可证，保留适用的原有声明，并在改过的文件中注明修改。发布派生版时，请按[项目维护约定](../README.md#开源许可与官方维护)标明自己的发行名称和上游来源。

平台源码暂未开放外部合并请求（PR）。分享你制作的鸿蒙应用或元服务，请使用[作品发布与目录收录指南](app-submission.md)中的表单。

> [!CAUTION]
> **安全问题反馈规范**  
> 如在源码或使用中发现潜在安全漏洞，请先联系维护者约定私密反馈方式，**切勿在公开 Issue 中贴出可直接利用的攻击细节**，也不要附带真实凭据、私钥、配对文件、签名材料或原始抓包。  
> 请牢记：外部开源项目的构建脚本（如 `hvigorfile`）在编译时会实际执行代码，个人工作室**仅供拥有者本人及受信设备使用**，不应改造成面向公众开放的多租户构建服务。
