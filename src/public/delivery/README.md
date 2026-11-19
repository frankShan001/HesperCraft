# Delivery 构建与交付模块

标准 Python 包 `harmony_delivery`，由 `pyproject.toml` 定义依赖和 CLI。职责包括选定工程的云构建、Relay 部署、SSH 转发和设备诊断；设备交付适配可由 Foreman 调用。实际安装需核对设备上的包名和版本。

安装包不设固定的 64 MiB 大小上限。构建与签名仍检查文件类型、来源、长度、摘要和身份；临时材料受可用磁盘空间、并发槽及解包安全检查约束。大包摘要采用流式计算，包内元数据的读取上限保持有效。操作系统、SDK 和设备剩余空间仍可能限制实际可安装的包。

启用 `packageDelivery` 后，手机通过 HTTPS 系统后台代理下载并保留安装包，支持暂停与续传。长度和 SHA-256 校验通过后，由用户继续原任务；HDC 将手机沙箱中的包复制到设备安装目录，核对散列和字节数后安装，不经云端回传或重复上传。未启用该配置时保留原 HDC 交付方式。安装阶段仍依赖设备调试通道，500 MB 真机下载和装机需要单独验证。

## 开发环境

在项目根目录 PowerShell 创建模块虚拟环境并安装开发包：

```powershell
py -m venv src/public/delivery/.venv
& .\src\public\delivery\.venv\Scripts\python.exe -m pip install -e .\src\public\delivery
& .\src\public\delivery\.venv\Scripts\harmony-delivery.exe --help
```

Linux/macOS 使用 `python3` 和 `.venv/bin/` 中对应的命令。默认集成检查不要求安装此包，而由 Devtools 为测试进程设置本模块的 Python 导入路径。

模块目录内也可运行 `py -m harmony_delivery --help`；生产实现不修改 `sys.path`，不从工作区根导入散落脚本。

仅使用旧 Lab 官方 CLI 实验流程时，另安装本模块锁定的官方工具依赖；新应用默认 AGC Connect API 路线不需要这一步。运行任务时不会自动下载、全局安装或升级 CLI：

```powershell
npm --prefix src/public/delivery ci --registry=https://registry.npmjs.org --ignore-scripts
```

签名子进程使用显式 `--deveco-home` 或 `DEVECO_HOME`，只为该子进程设置 SDK 和 JBR 环境，不搜索安装目录。Python 依赖包含 `json5`，用于正确读取带注释的工程配置。

## 命令

- `build <courier|dice|signing-demo|工程路径> --remote-dir <绝对远程目录>`：上传工程及签名输入并触发云构建。
- `deploy-relay`：先验证本机 TLS pairing 配置，再检查远端 Node/TLS/Registry，上传 Relay 源码和 systemd 单元并启用服务。
- `enroll-device --hdc <本机HDC> --target <已授权设备>`：通过显式本机 USB 或直连局域网 HDC 初始化 Courier 首次凭据；SSH 只更新 Relay hash-only Registry。
- `check-device-ui`：通过 SSH / hdc 对固定设备 target 只读确认前台 Courier，并核对发现、我的应用、创作、我的四个导航项 ID 与无障碍标签；不发送 Relay 消息或修改应用数据。
- `check-profile <profile.p7b> --bundle <包名> --require-acl <权限>`：只读检查 CMS 封装的调试 Profile 的类型、有效期、包名与权限；`--require-acl` 可重复。输出脱敏 JSON，失败返回非零。该检查不验证密码学签名，也不能证明设备已授予权限或后台保活成功。
- `signing doctor --project <实验工程>`：检查本机官方工具及独立无签名工程。
- `signing inspect --project <实验工程>`：只读检查签名是否已配置。
- `signing status --project <实验工程>`：检查官方工具登录状态；不会打开登录页，`logged_out` 是明确的查询结果。
- `signing login --project <实验工程>`：显式启动官方账号授权，完成后重新查询登录状态。
- `signing prepare --project <实验工程>`：串行生成独立实验工程的调试签名，再核对 Profile 的包名、有效期及 SYSTEM ACL。不会执行安装、发布或强制再生已有身份。

`enroll-device`、`check-device-ui` 和 Courier 升级工具默认目标为 `com.harmonyfactory.courier.firstconnect`；需要其他包时显式传入 `--bundle`。节点更新清单必须包含 `bundleName`，且与基线包、候选包和升级回执一致；旧的无包名清单及状态不会被自动当成当前身份使用，迁移时应采用独立清单和回执路径。

上述签名命令均支持 `--deveco-home <安装目录>`。实验签名准备只接受独立实验工程，不接受已有 Courier 或已有签名配置。

上述 `signing` Lab 命令实现在 `harmony_delivery/signing/`，可由内部服务调用 `SigningService`，也可经本模块 CLI 得到稳定 JSON；该实验路径固定调用官方 DevEco CLI 1.3.10。它不是新的 HTTP 服务，也不托管所有开发者的账号。账号登录态继续由官方工具维护。官方 CLI 的账号信息和原始响应不进入手机回执或公共日志；状态格式变化会返回 `E_AUTH_UNKNOWN`，不猜测登录成功。

同一实验工程使用独占签名锁。若生成超时，返回 `E_SIGNING_UNCERTAIN` 并保留锁；先核对官方工具进程与工程材料，不自动重试、不自动删除不明锁。签名内容检查通过仍不代表密码学验签、设备授权或后台验收通过。

新应用使用自己的 AGC Connect API 配置和独立签名身份；节点服务以私有配置和可信 HDC 目标调用。设备登记需要拥有者明确授权。远端写入结果不明确时保留状态并先查询，不盲目重放。Python 签名准备依赖 `cryptography` 和 `json5`；配置见[本地开发与配置指南](../../../docs/development.md)。隔离模拟通过不代表真实 AGC 新身份和安装通过。

首次连接测试用的独立 Courier 由 `python -m harmony_delivery.signing.first_courier` 处理，使用标准输入传入 JSON，执行 `stage`、`warmup`、`prepare`、`recover` 和 `build`。它创建独立工程和签名身份，运行前需准备固定版本公开源码、受信节点描述及相应 SDK、AGC 配置和设备信息；不会读取既有 Courier 的签名材料。保留的历史身份保护仅用于拒绝误用既有生产身份，不限制用户自有节点。维护者已协助完成真机验证，通过单独部署的 VPN 连接首次安装了快递员。标准节点包和电脑首装的适用条件见[首次部署与手机接入](../../../docs/workshop-setup.md)。

Delivery 优先使用进程环境变量 `FACTORY_DELIVERY_ENV_FILE` 所指定的私有配置文件，未设置时使用 `FACTORY_ENV_FILE` 或默认配置；显式 SSH 环境变量仍优先。Foreman 使用独立 AI 配置时，建议同时指定两份配置，避免 SSH 交付误读引擎配置。

统一配置见 [本地开发与配置指南](../../../docs/development.md)。调用这些操作需要对应授权；导入包或显示帮助不会连接远端。

SSH 使用私有 `known_hosts` 做 TOFU 主机密钥校验：首次连接记录公钥，后续连接由 Paramiko 严格拒绝已记录主机密钥的变化；记录文件默认位于用户配置目录 `.ssh/harmony_factory_known_hosts`，POSIX 权限为 600，可通过 `SERVER_KNOWN_HOSTS` 指定其他路径。首次接入当前节点前，应通过已有可信会话核对服务端指纹；也可用 `SERVER_HOST_KEY_SHA256=SHA256:...` 显式固定指纹。主机密钥变化时工具失败关闭，不自动覆盖记录。构建工具不是外部源码沙箱。

### Courier 升级安全门禁

`python -m harmony_delivery.upgrade_courier` 的交付路径要求 `--baseline-hap`、`--baseline-sha256` 与 `--deveco-home`；`--check-only` 只做本地预检，`--require-acl` 可重复指定候选所需 ACL。建立 SSH 前先核对基线散列，对基线和候选调用官方工具验签并比较证书链及应用身份，再检查候选 Profile 有效期、所需 ACL、模块权限声明和递增版本。过期基线可作为历史身份锚点，但官方工具若拒绝仍失败关闭。`--verify-receipt` 仍是只读回执检查，沿用原有参数。

Courier 升级应保留原应用身份，并核对包签名、身份、版本和散列；安装后还需查询设备实际包名与版本。只读预检本身不等于安装成功。

### Relay TLS 部署

`deploy-relay` 默认读取 `local/config/pairing-v2/`，可用 `RELAY_PAIRING_DIR` 指定其他本机目录。部署前要求目录和配对文件为普通文件而非符号链接，并验证服务器证书与私钥可配对、证书指纹和 `trust.json` / `foreman-pairing.json` 来源一致，且 Relay 状态的单设备身份与 Foreman 配置相同。配置缺失或来源不一致会在建立 SSH 连接前以 `E_CONFIG_AUTH` 失败。

远端安装位置为 `/opt/harmony-factory/relay/`：源码位于 `src/`，私有材料位于权限为 700 的 `private/`，其中密钥、证书、Relay 状态和环境文件权限为 600。部署只复制 `server-key.pem`、`server-cert.pem` 和 `relay-state.json`；不复制 CA、CA 私钥、Foreman 配对资料或一次性配对码。环境文件只含 TLS 文件路径及注册/代理端口。切换 systemd 单元前会先通过 `node --check`、`tls.createSecureContext` 和 `Registry.read()` 校验 staged 文件；任一检查失败都不会切换服务。

若远端状态不存在，首次部署才复制本机状态。远端已有状态时会保留兑换记录，并验证版本、代理身份及证书来源；身份或证书不匹配会安全拒绝，不会覆盖。服务只有在 systemd 最终报告 `active` 后才报告部署完成。部署函数不得在 mock/检查流程外自动连接真实服务器；调用 `deploy-relay` 是明确的 SSH 和服务操作。

构建只选择应用工程输入，生成脚本放 `local/generated/delivery/`；保留构建日志与退出状态，失败不宣称完成。默认测试使用替身连接，不证明云端环境和签名当前有效。

### 首次设备初始化与日常 HDC 管理

以下为单独使用 Delivery 工具的手动登记方式。标准工作室在初始化向导中使用接入码批准手机；手动登记时，先通过用户已授权的 USB 或直连局域网 HDC target 运行 `enroll-device`。

```powershell
harmony-delivery enroll-device --hdc "C:\path\to\hdc.exe" --target <已授权设备target>
```

该命令先对明确 target 做 shell marker 往返，再从 Courier app-private files 读取一次性 RSA-3072 公钥。公钥校验通过后才连接已 pin 的 SSH 节点，使用 Relay Registry 身份生成凭据；Relay 只保存 token 的 SHA-256，凭据经 OAEP 加密后通过同一 HDC target 写回 app-private envelope。命令不会显示凭据，也不会把公钥或 envelope 上传到 SSH 节点。首次初始化不需要人工输入配对码。若公钥不存在或已被手机清除，命令失败关闭，不会轮换已有设备身份。完成初始化后，Courier 平时使用 TLS Relay；无需保持 USB/局域网 HDC。

### 本机 HDC 的 SSH 转发

后续需要通过云节点管理已授权设备时，在模块目录启动转发（需要保持终端运行）：

```powershell
py -m harmony_delivery.ssh_forward
```

默认仅在本机 `127.0.0.1:27101` 监听，通过 SSH `direct-tcpip` 连接节点的 `127.0.0.1:7101`。可用 `--local-port` 和 `--remote-port` 调整端口；两端地址固定为回环地址。HDC 操作应显式选择 `127.0.0.1:27101`，按 `Ctrl+C` 关闭转发。SSH 读取既有私有配置，不通过命令行传入密码。本工具不启动或停止 HDC；实际设备交付仍需独立验证。

## 个人节点备份

`scripts/backup-personal-node.py` 默认只显示计划；由管理员将该脚本安装到独立的 `/opt/harmony-node/maintenance/backup-personal-node.py`，并将 `deploy/personal-backup.service` 和 `.timer` 分别安装为 systemd 的 `harmony-node-backup.service` 和 `harmony-node-backup.timer`。先创建 root 拥有、权限 0700 的 `/var/backups/harmony-node`；timer 每日 UTC 19:30（北京时间 03:30）执行，不要求个人服务或公共中心服务运行。安装、启用和真实服务器演练需单独执行，本仓库测试并不证明目标服务器已通过。

Linux root 执行脚本 `--run` 可备份固定个人目录，`--verify` 校验最新归档和逐文件摘要，`--restore-drill` 在备份目录下新建私有随机目录逐文件提取并校验后清理；没有覆盖生产环境的恢复命令。备份包含私密配置和签名材料，以 root 0600 文件保存，应另行安排受保护的异机副本。归档携带路径、所有者、权限和文件摘要；不包含可重建的构建输出及缓存。仅清理超过 14 份且完整校验通过的本工具备份，损坏或未知文件保留。

恢复个人节点时，`jobs-v2/tasks.json` 与 `jobs-v2/notifications/` 必须来自同一份已校验归档，并在 Foreman 停止后作为整组恢复。若任务全局序号落后于通知的持久游标或已发送序号，远程推送会锁定为 `E_PUSH_STATE_DIVERGED`；不能单独删除通知状态来绕过。相同序号仍不能证明历史相同，故不支持从不同归档拼接这些文件。此脚本只提供隔离恢复演练，未实现生产覆盖恢复。

运行时任务处于 queued/running 则返回 `skipped` / `E_BUSY`；状态无效、任务目录不在固定范围、危险链接或来源变化时拒绝备份。检查前后会重新核对任务状态和全部纳入文件散列，但服务目前没有统一的备份冻结协议，不能保证最后一次检查之后没有新任务开始，因此不能把该机制称为原子快照；安排业务静默后再备份。系统服务的挂载沙箱和恢复演练必须在目标 Linux 主机分别验收。
