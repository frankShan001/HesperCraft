# Relay 连接模块

Relay 提供 TLS 配对、鉴权、拥有者 / 设备定向路由、撤销和设备通道，不承担工程编排。Foreman 离线时新需求明确返回未受理，Relay 不代存任务；已受理任务由 Foreman 持久化并支持同步。

启动前必须配置 `TLS_CERT_FILE`、`TLS_KEY_FILE`、`RELAY_STATE_FILE`；`REG_PORT` 默认为 9100，`PROXY_PORT` 默认为 7101，设备代理只监听节点回环地址。配置就绪后运行：

```powershell
npm --prefix src/public/relay start
```

全新环境通过 `scripts/pairing.py init` 初始化私有配对材料；`invite` 创建一次性邀请，`revoke` 撤销角色凭据。参数和部署边界见[本地开发与配置指南](../../../docs/development.md)。不要公开私钥、凭据或配对码；现有状态不得随意覆盖。部署由 Delivery 显式执行，并先验证 TLS 及状态。

Relay 在 TLS 完成后要求 15 秒内鉴权；已鉴权连接每 15 秒发一次应用层 PING，90 秒没有对应 PONG 就断开。移动端后台调度较慢，因此心跳阈值保留 90 秒。可用 `RELAY_AUTH_TIMEOUT_MS`（100–300000）、`RELAY_HEARTBEAT_INTERVAL_MS`（50–60000）和 `RELAY_HEARTBEAT_TIMEOUT_MS`（至少心跳间隔的 2 倍，最多 300000）调整，非法值会拒绝启动。代理连接须在 15 秒内完成 `READY`；READY 后双向原始 HDC 数据连续 5 分钟无活动会清理会话。代理每会话预就绪队列上限 256 KiB、总上限 1 MiB；写缓冲设置每客户端 512 KiB、全局 8 MiB 界限并在下游拥塞时暂停上游读取。可用 `RELAY_PROXY_READY_TIMEOUT_MS`（100–300000）和 `RELAY_PROXY_IDLE_TIMEOUT_MS`（100–3600000）覆盖代理时限。

生产日志只输出固定安全事件码，不包含连接地址、身份、证书或消息内容；TLS 握手拒绝日志最多每分钟 5 条。

设备代理短连接关闭后，同一手机连接迟到的 `READY`、`CLOSE` 或完整 `DATA` 帧应被丢弃，不能把它当作身份越权并断开整条 TLS。Relay 为每条已鉴权连接保留最近 64 个已关闭子会话；记录不跨连接共享，未知或其他连接的会话仍返回 `E_AUTH_ROLE`。丢弃 `DATA` 时仍按长度消耗完整帧，避免把旧数据解释成新命令。跨模块关键路径验证位于 `src/public/devtools/tests/integration/test_tunnel.py`。

## 独立账号部署与迁移

`deploy/hm-tunnel.service` 默认使用无登录、无附加组的 `harmony-relay` 系统账号。TLS 接入和设备代理仍使用原地址与端口；进程只使用文件及 TCP，不启动 HDC。systemd 单元限制能力、文件系统和地址族，并提供 `MemoryMax=1G`、`TasksMax=128`、`LimitNOFILE=4096` 候选上限；目标机应先测量当前占用、连接峰值和 systemd 版本，确认不会触发资源限制后再使用。`ProtectSystem=strict` 下仅 Relay 私有目录可写，TLS 和环境文件另外单独只读挂载；中心、控制台和 Foreman 私有位置被排除。具体语义及目标机版本要求以 [systemd.exec 官方说明](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) 为准。

唯一权威状态路径继续是 `/opt/harmony-factory/relay/private/relay-state.json`。迁移只调整以下既有文件及目录，**不重新生成或替换证书、私钥、Registry、地址或端口**：

| 路径 | 预期权限 / 用途 |
|---|---|
| `/opt/harmony-factory/relay/private` | `root:harmony-relay`、`01770`；sticky 位保护 root 所有文件，目录写权限用于 Registry 同目录锁、临时文件和原子替换 |
| `private/relay-state.json` | `harmony-relay:harmony-relay`、`0600`；现有字节保留，配对后正常更新 |
| `private/server-cert.pem`、`private/server-key.pem` | `root:harmony-relay`、`0640`；现有字节保留，进程可读不可更改 |
| `private/relay.env` | `root:root`、`0600`；systemd 管理器读取，保留原有监听与时限配置 |
| `src/server.js`、`src/auth.js`、`scripts/registry_mutate.py`、systemd 单元 | `root:root`、`0644`；代码目录 `root:root`、`0755` |

不要把 CA 私钥、Foreman 配对明文、AI 凭据、中心凭据或签名材料放进 Relay 可读范围。迁移前必须审计 private 内其他文件、ACL 和祖先目录，确认 `harmony-relay` 没有其他组、不可读取其他私有资料；不得递归更改项目、签名或中心文件。`registry_mutate.py` 使用固定状态路径，客户端仅经受保护的 SSH 标准输入传递摘要，由 `/usr/sbin/runuser -u harmony-relay` 执行；它与 Relay 及 `pairing.py` 共用 `relay-state.json.lock`，并在写文件后同步文件和目录。管理员执行 `pairing.py invite/revoke` 时也须以 `harmony-relay` 身份运行并指向同一目录，禁止 root 直接原子替换 Registry。原始 CA、Foreman 配对资料及签名材料不参与此迁移。

实施前先只读记录运行中的 unit、进程 UID、监听端口、HDC 进程及目标、目录/文件权限、服务资源峰值、systemd 版本和现有连接；核对 `/usr/local/bin/node` 的真实路径不在 `InaccessiblePaths` 中。确认无进行中的生成、传输、安装、配对或 Registry 更新；备份 unit、代码、权限和状态用于恢复，私有备份仍保持 root 专用，并在不输出材料的情况下核对原证书、私钥、状态备份与来源字节一致。不得覆盖已有锁；发现锁须先调查持有者。`harmony_delivery.deploy_relay` 在预检后将新代码暂存，在同一 Registry 锁内检查账号、调整白名单权限、以目标 UID 检查 TLS 和状态，再切换 unit 并尝试限时重启；失败时尝试恢复旧代码及 unit。SSH 中断或回滚未确认时保留 root 私有 staging，必须先只读核对，不能再次盲目部署。

同机单实例不能真正滚动替换同一监听端口：最终切换需要一次短暂 Relay 重启，现有连接和设备代理流会断开。先在隔离端口、独立状态副本和测试身份上检查新账号与沙箱，不对生产状态写入；保持生产实例运行直到切换窗口。建议切换前设定有界窗口：重启最多等待 30 秒，手机与 Foreman 自动重连及只读设备探测最多观察 120 秒；这是操作上限而非保活承诺，后台设备未按时恢复也不能宣称通过。切换后分别核对目标 UID、unit 的实际沙箱和资源限制、原 TLS 证书指纹、原端口/回环代理、手机与 Foreman 重新鉴权及 Foreman 的设备探测；再由真实设备的只读命令确认链路，禁止把 `active` 或 TLS 握手当成设备可用。若超出约定观察窗口或任一必需检查失败，按预先准备的 unit 和文件权限快照回退；恢复服务时继续使用最新的唯一 Registry，不能把旧备份覆盖迁移后已经变化的状态。

HDC daemon 与 Relay 是不同进程：Relay 只转发到手机的受控回环通道，不直接启动、终止或拥有 HDC daemon。Foreman 连接本机代理时的 HDC 服务进程、用户隔离和实际 target 需要在目标机分别核对；切换 Relay 不授权全局重启 HDC、移除其他 target 或强制停止手机进程。后台重连和长时间保活仍按单独证据判断。

本地 TLS 集成测试覆盖鉴权、撤销、配对码重放和二进制代理。后台连接恢复应在目标设备上验证；当前实现不构成可直接开放的多用户执行服务。
