# 本地开发、工作区配置与开源发布规范

本文汇总了本项目的本地开发检查命令、在电脑上独立运行目录客户端的方法、工作区与环境变量配置、公开源码清单导出机制以及代码贡献与安全反馈规范。如果是首次搭建云端工作室，请阅读[首次部署与手机接入](workshop-setup.md)。

---

## 一、运行工作区检查与按模块开发

在项目根目录下使用 PowerShell（需要安装 Node.js 24、npm 与 Python，其中 Node.js 24 用于直接运行原生 TypeScript 测试）：

```powershell
npm --prefix src/public install
npm --prefix src/public test
npm --prefix src/public run check
node src/public/devtools/scripts/onboarding/doctor.cjs
```

- **`npm --prefix src/public test`**：运行由 `src/public/devtools/` 编排的默认集成测试（自动生成临时证书，拉起本地 TLS Relay 与 Foreman 服务，并用模拟手机验证配对、撤销、定向路由、任务持久化同步及二进制代理；编译与远端部署使用测试替身，无需云服务器或真机）。运行 Python 侧测试需先安装 `src/public/relay/scripts/requirements.txt`。
- **`npm --prefix src/public run check`**：检查两区源码目录归属、ASCII 源码路径、公私模块依赖隔离、JS 语法以及 Markdown 本地链接有效性。
- **`doctor.cjs`**：以只读方式检查本地配置与目录权限，不自动联网或启动后台服务。

### 按模块开发入口

| 想修改的部分 | 所在目录与常用命令 |
|---|---|
| **手机客户端界面与隧道** | 用 DevEco Studio 打开 `src/public/courier/`；命令行构建：`cmd /c src\public\courier\scripts\build.bat` |
| **TLS 连接与设备中继** | `src/public/relay/`；启动服务：`npm --prefix src/public/relay start` |
| **AI 会话编排与任务执行** | `src/public/foreman/`；启动服务：`npm --prefix src/public/foreman start` |
| **工程构建、签名与设备交付** | `src/public/delivery/`（标准 Python 包 `harmony_delivery`，建议使用独立虚拟环境，详见 [Delivery 说明](../src/public/delivery/README.md)） |
| **作品目录客户端与源码检查** | `src/public/catalog/`；独立运行方式见下文或 [Catalog 说明](../src/public/catalog/README.md) |
| **工作室管理台与初始化脚本** | `src/public/control-plane/`；说明见 [Control 说明](../src/public/control-plane/README.md) |
| **工作区检查、集成测试与图标工具** | `src/public/devtools/`；说明见 [Devtools 说明](../src/public/devtools/README.md) |
| **独立示例鸿蒙工程** | 用 DevEco Studio 分别打开 `src/public/examples/dice/` 或 `src/public/examples/signing-demo/` |

### 在电脑上独立运行目录客户端（Catalog CLI）

即使不部署云端工作室，也可以在本地单独运行 `catalog` 模块浏览目录或管理个人项目清单：

```powershell
npm ci --prefix src/public/catalog --ignore-scripts --workspaces=false
```

新建一份本地配置文件（如 `D:/hespercraft/catalog-client.json`），将 `directory` 设为存放数据的绝对路径（如需读取公开目录可加上 HTTPS `centerUrl` 或本地 `centerFile`）：

```json
{
  "directory": "D:/hespercraft/catalog-state",
  "ownerId": "my-owner",
  "deviceId": "my-device"
}
```

随后即可在终端查询目录或个人项目：

```powershell
npm --prefix src/public/catalog start -- --config D:/hespercraft/catalog-client.json catalog.list
npm --prefix src/public/catalog start -- --config D:/hespercraft/catalog-client.json projects.list
```

---

## 二、工作区环境变量与工程配置

### 1. 本机工作区配置（`local/config/factory.env`）

本地私有配置位于 `local/config/factory.env`（已由 `.gitignore` 忽略入库）。首次使用时可从模板复制：

```powershell
New-Item -ItemType Directory -Path local/config -Force | Out-Null
if (-not (Test-Path local/config/factory.env)) {
    Copy-Item src/public/devtools/config/factory.env.example local/config/factory.env
}
```

Foreman 可用 `FACTORY_ENV_FILE` 指定引擎配置；Delivery 依次选择 `FACTORY_DELIVERY_ENV_FILE`、`FACTORY_ENV_FILE` 或默认文件。Foreman 使用 SSH 交付时建议将两者分开指定。

| 配置项 | 用途说明 |
|---|---|
| `FACTORY_PAIRING_FILE` | Foreman 私有配对文件路径（含 TLS 信任与凭据），由进程环境变量指定 |
| `FACTORY_TASK_DIR`、`PIPELINE_CONFIG_FILE` | 任务存储目录与流水线配置路径，默认分别为 `local/jobs/` 和 `local/config/pipeline.json` |
| `REG_PORT`、`PROXY_PORT` | Relay TLS 接入端口（默认 9100）和本机设备代理端口（默认 7101） |
| `TLS_CERT_FILE`、`TLS_KEY_FILE`、`RELAY_STATE_FILE` | Relay 启动所需的证书、私钥与配对状态文件路径 |
| `AI_PROVIDER`、`AI_TIMEOUT` | Echo / CLI / API 引擎类型与超时（毫秒，100–3600000） |
| `AI_INPUT_MODE` | CLI 输入模式：默认 `argument`；支持标准输入的 CLI 可选 `stdin`（UTF-8 不超过 128 KiB） |
| `AI_EXECUTABLE`、`AI_ARGS_JSON`、`AI_WORKSPACE_DIR` | CLI 可执行文件、JSON 字符串数组形式的固定参数及工作目录（`shell: false`） |
| `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL` | API Provider 所需的服务参数 |
| `SERVER_HOST`、`SERVER_PORT`、`SERVER_USER`、`SERVER_PW` | Delivery 的 SSH 目标工作室配置 |
| `SERVER_KNOWN_HOSTS`、`SERVER_HOST_KEY_SHA256` | SSH `known_hosts` 路径（持久 TOFU，严拒密钥变更）及可选的 `SHA256:...` 指纹固定值 |
| `SIGNING_DIR` | 云构建使用的签名材料目录，默认当前用户 `.ohos/config` |

全新 Linux 工作室的首配脚本还会在 `pipeline.json` 中配置 `packageDelivery`（指定共享目录 `/var/lib/harmony-node/packages`、`nodeId` 与 `origin`），由 Foreman 写入安装包、Control 以独立单包 Bearer 令牌提供 HTTPS 下载（详见[Linux 工作室底层参考](linux-operations.md)）。

单独使用 Delivery 工具且已通过 USB 或局域网授权 HDC 时，可执行手工设备登记：

```powershell
harmony-delivery enroll-device --hdc "C:\path\to\hdc.exe" --target <已授权USB序列号或直连局域网target>
```

### 2. HarmonyOS 工程配置

Courier 与 `src/public/examples/` 下的示例工程各自使用本机的 `build-profile.json5`（含私有签名信息，忽略入库）；仓库中公开的 `build-profile.example.json5` 不含签名材料，供新环境复制为构建起点。SDK 路径由各工程的 `local.properties` 或 `DEVECO_HOME` 确定。本机签名材料保存在 `local/signing/` 或模块私有目录中，切勿加入公开模板或提交入库。

---

## 三、公开文件清单与源码导出

公开源码以 [`src/public/devtools/release/public-files.json`](../src/public/devtools/release/public-files.json) 为唯一白名单，逐个列出允许对外交付的文件。新增公开源码或文档需明确加入该清单，不会自动把整个本地开发目录公开（公开与私有范围原则见[项目概览](overview.md#公开内容边界说明)）。

在项目根目录执行以下命令可校验或导出公开源码：

```powershell
# 检查新工作室的目录读取和离线回退
node --test src/public/devtools/tests/catalog-source.test.cjs

# 核对公开清单、普通文件属性及公开文档内部链接（不联网、不启动服务）
node src/public/devtools/scripts/export-public.cjs --check

# 导出干净的公开源码副本到尚不存在的绝对路径
node src/public/devtools/scripts/export-public.cjs --output D:/releases/hespercraft-source
```

导出器仅复制清单内的文件，自动将根目录开发版 `AGENTS.md` 替换为公开的[开发者与 AI 协作约定](../src/public/devtools/release/developer-instructions.md)，并生成包含逐文件 SHA-256 的 `PUBLIC-MANIFEST.json`；同时会主动拦截带日期的内部工作记录、交接文档、历史验收记录和一次性迁移脚本。

---

## 四、贡献准备与安全问题报告

- **贡献准备说明**：本项目公开仓库位于 [HesperCraft](https://gitcode.com/shansjl/HesperCraft)。目前项目的开源许可证尚待最终确定，维护者暂未开放外部平台源码合并（PR）。如果你想分享自己制作的鸿蒙应用或元服务，请直接通过[作品发布与目录收录指南](app-submission.md)中的三个表单提交，无需修改本仓库代码。
- **安全问题报告**：如果你在使用或阅读源码时发现了潜在的安全漏洞，请先联系维护者约定私密反馈方式，**不要直接在公开 Issue 中贴出可直接利用的攻击细节**，也不要在公开讨论中附带真实凭据、私钥、配对文件、签名材料或原始抓包。请记住，外部开源项目的构建脚本（如 `hvigorfile`）在编译时会实际执行代码，个人工作室仅供拥有者本人及受信设备使用，不应直接改造成面向公众开放的多租户构建服务。
