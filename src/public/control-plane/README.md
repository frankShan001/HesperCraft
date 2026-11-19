# 自有工作室控制面

Control 是独立的单 owner Node.js 24 管理服务，提供工作室初始化向导、日常 Web 管理台、AI 工具受管安装与模型配置、AGC 签名配置、手机接入审批以及电脑 AI 的远程 MCP 接口。初始化只创建受限状态目录、管理密码凭据和服务配置，**不会自动安装或选定任何 AI CLI**。控制面、公共中心和 Courier 配对的身份彼此独立。

首次自建工作室可直接在云服务器克隆本仓库，运行 `scripts/setup-from-git.py` 准备依赖并预检，再运行 `scripts/setup-node.py` 安装。[服务器端命令](../../../docs/workshop-setup.md#materials)

会话工程将 CLI 目录和原生会话按工程隔离，正式构建与签名分开。既有工作室升级前须核对历史混合目录，不能直接启用后假定旧会话已迁移。参见[工厂助手：连续对话与多工程隔离](../../../docs/assistant-guide.md)。

## 日常管理台

新工作室强制改密后自动进入初始化向导。签名、AI、手机审批和可选通知均在向导内操作，步骤保存在工作室上。最后点“进入总览”结束引导；日后可从工作室设置的首次配置页重新打开。

总览提供工作室状态和近期操作。日常入口包括应用管理、会话历史、日志、AI 工具、模型与 API Key、连接管理和工作室设置。业务任务与阶段日志从总览的「全部操作」进入。

图文操作见[工作室管理台与离线通知](../../../docs/workshop-console.md)。Web 源码按 `app.js`（登录及导航）、`workspace.js`（日常业务）、`tools.js`（AI 工具）、`settings.js`（工作室配置）拆分，统一使用同源管理 API。

工具接口的 `installationStatus` 为 `installed` / `absent` / `check_failed`，范围为 `installationScope: managed_directory`。手工安装类别也检查受控目录，不直接当作未知。已存在但未完成隔离执行验证的工具，`nodeInstalled=true`、`nodeVersionVerified=false`；不能据此激活模型。检查失败附 `installationCode`，不虚报“未安装”。

应用、会话和业务任务通过受限执行器 `console.read` 读取既有 Foreman 快照。读取不创建应用或任务、不修改会话、不触发模型调用；手机当前安装状态仍由手机核对。默认从执行器的 `foremanTaskFile` 或工作室 `foreman.env` 配置定位数据，禁止浏览器传入文件路径。服务日志只允许读取 Control、Foreman、Relay 的固定 systemd 单元；当前实现提供最近 500 条内的分页，单页最多 40 条，并非无限期日志归档。

## 本地启动

```sh
node src/public/control-plane/src/cli.js init --state-dir /absolute/private/control-state --origin https://node.example.com --browser-origin https://node.example.com:9443
node src/public/control-plane/src/cli.js serve --state-dir /absolute/private/control-state
```

全新工作室在私有浏览器入口 `https://node.example.com:9443/console/` 使用初始密码 **666666** 登录，随后必须设置 8–128 个字符的新密码。改密前只允许查看登录状态、退出和提交新密码，管理接口会拒绝访问；刷新页面也不能跳过。新密码保存为加盐 scrypt 摘要，改密后初始密码及此前的管理台会话失效。`--origin` 是手机使用的公网源，`--browser-origin` 是独立的私有浏览器源，两者均为不含路径的完整 origin。默认私有和手机监听分别为 `127.0.0.1:8765`、`127.0.0.1:8766`，`--host` 只允许回环地址。HTTPS 反向代理须将私有 9443 的 `/console/` 转到 8765，将手机 443 的 `/console/` 转到 8766，并传递原始 Host；443 的页面只提供迁移提示。提供的 systemd、Nginx 文件仅为示例，不会自动安装或覆盖已有配置。服务目录与私有文件在 Unix 分别设为 0700/0600；Windows 访问控制需另行配置。首次初始化不会覆盖已有配置或凭据。

全新 Linux 工作室会为已签名安装包配置共享 spool；Foreman 写入，Control 只读。公网 443 的 `/console/api/v1/packages/<包ID>/content` 使用独立 Bearer 令牌提供 HTTPS `GET`/`HEAD` 与 Range 下载，不使用 owner 会话。Nginx 对此路由须关闭代理缓冲和访问日志，并保留授权与范围请求头；见[Linux 工作室底层参考](../../../docs/linux-operations.md)。

旧工作室保留原管理员令牌和已批准手机授权，升级不会启用默认密码。旧令牌仍位于原状态目录的 `owner-token` 中；一键安装的默认路径是 `/var/lib/harmony-node/control/owner-token`。新部署改用 `owner-password.json`，不生成旧令牌文件。管理员密码与手机管理授权独立，修改密码不撤销已批准手机。

登录页根据当前节点状态显示“管理令牌”或“管理密码”，没有独立的旧版登录入口。管理令牌仍在使用的工作室可正常登录，再到“工作室设置 → 账号安全”设置自己的密码；页面更新不会自动迁移或重设凭据。登录页不再展示服务器取用命令，管理者如需查找原令牌，应在自己的服务器终端查看上述状态文件，切勿把内容发送给他人。

工具列表将安装状态、当前账号授权状态和模型就绪状态分开返回。网页或手机选择、重复选择工具不会重新发起官方登录，也不会激活其他配置；已授权账号只按实际绑定展示。手机便捷授权目前仅接入 CodeBuddy，其余 CLI 的配置由网页管理台完成；`?tool=qwen` 等入口可定位工具，不会自动安装或授权。已授权工具的重复授权请求会返回 `E_AI_ALREADY_AUTHORIZED`，不会清空原授权证据。

工具的模型调用与工厂助手接入统一定义在 `src/tool-capabilities.cjs`。当前 CodeBuddy/Qwen/Gemini 有 ACP 连续会话适配，码道通过原生 HTTP/SSE 接入连续会话与工作室 MCP；Codex/Claude/DSH 仅接入模型调用。只有具备会话适配的工具可以激活为工厂助手；模型调用通过不自动赋予会话、图片或开发工具能力。配置保存和模型测试不切换当前 AI，启用完全相同的已验证配置可复用结果，配置变化则重新验证。具体支持范围见[工作室管理台与离线通知](../../../docs/workshop-console.md)。

## 当前接口

连接管理的“MCP 接入”为电脑 AI 签发独立的只读或管理凭据。远程入口 `/console/api/v1/mcp` 使用无状态 Streamable HTTP JSON 响应，兼容 MCP 2025-11-25；不提供旧 SSE 入口或 OAuth 自动发现。只读可查工作室、应用、会话、任务和日志，管理可按现有 API 安装 CLI、配置模型及完成账号/签名/通知设置。凭据只显示一次，磁盘仅存摘要；owner 可查看最近使用和操作记录、随时撤销。它不是任意 SSH 或 shell 通道。配置步骤和完整权限见[用服务器 AI 搭建工作室与接入 MCP](../../../docs/local-ai-setup.md)。

初始化页另有可选的“测试通知”配置：通过自己的华为账号扫码确认，再由接口开通服务和创建项目级服务账号。私钥留在工作室；只复用本工作室已保存的账号，不接管其他服务账号。Web owner 专用接口为 `GET /push/status`、`POST /push/authorization`、`GET /push/authorization/{id}` 和 `POST /push/configure`，共同遵循下述会话、同源及 CSRF 保护，手机管理端口不开放这些操作。新工作室发送配置默认放在 Foreman 私有 HOME 的 `push/`；安装器预设同一路径的 `FACTORY_PUSH_CONFIG`，配置文件出现后即可读取，无需为通知重启工厂。

向导仅配置 MARKETING 测试消息，配额、Profile 更新、实际送达边界及官方来源见[工作室管理台与离线通知](../../../docs/workshop-console.md#配置离线通知可选)。

所有接口位于 `/console/api/v1`。Web 使用 `POST /session` 交换独立会话令牌，登录响应不设置 Cookie；浏览器使用 sessionStorage 和 `X-Node-Session`，修改请求须带同源 `Origin` 和 `X-CSRF-Token`。`GET /authentication` 返回当前登录方式和是否必须改密；`POST /session` 接受 password（兼容旧 token 字段），`GET /session` 返回当前 CSRF 和 mustChangePassword，`DELETE /session` 登出。`POST /password` 仅允许同源、CSRF 验证通过的管理台会话提交新密码；首次改密不需要再次填写初始密码，后续改密需同时提供 currentPassword。页面和登出响应可能设置过期 Cookie 以清除旧版本会话。手机入口不接受 owner 会话或 Cookie。手机可通过 `POST /device-requests` 提交独立 RSA 公钥与申请；owner 在 Web 核对并批准后，手机以 claim token 取回 RSA-OAEP-SHA256 加密的长期管理授权（v2，expiresAt 为 null），保存在手机安全密钥保护的存储中；管理员可在“待授权手机”撤销，撤销立即阻止后续管理请求。待批准申请十分钟到期，首次开发连接的领取窗口为批准后一小时；这些临时窗口不限制已领取的管理授权。旧 v1 短时授权按原期限处理，重新申请并批准后使用新策略。配对不等于授权。owner 会话也可通过 `POST /grants` 创建最多 60 分钟、指定 `read` / `manage` 范围的独立 Bearer grant，仅创建响应返回一次令牌；`DELETE /grants/{id}` 撤销。普通 Courier pairing 不具备此权限。

- `GET /health`, `/capabilities`, `/setup`, `/status`：管理面状态和能力；接入 root 管理的执行器后，服务状态来自实际检查；未能确认的状态保留未知，健康检查不证明端到端可用。
- `GET /factory/summary`、`/factory/applications`、`/factory/applications/{id}`、`/factory/sessions`、`/factory/sessions/{id}`、`/factory/tasks`、`/factory/tasks/{id}`、`/factory/tasks/{id}/logs`、`/factory/service-logs`：仅 owner 管理台会话可用的只读业务查询，不对手机 Bearer 或公开手机入口开放。列表支持分页及相应搜索筛选；详情以 owner/device 范围校验，重名而未指定范围时拒绝猜测。长指令和回复通过 `field=request|summary`、`offset`、`textLimit` 分段读取，前端拼接全文。响应不公开凭据、原始私钥和内部执行文件路径。
- `GET /tools`：候选工具及安装/版本状态；没有隔离探测器时状态为未知。每个工作室的只读探测最多两路并发，私人和手机入口合并同轮刷新，完成或失败即释放，不跨轮缓存；不同工作室不共享结果。`POST /tools/plan` 提供 `toolId` 和可选的精确 `version`，返回短期计划；`POST /tools/install` 提供 `planId` 和 `Idempotency-Key`，创建独立持久作业。安装及激活的验证不使用只读刷新结果，仍执行独立实时检查。
- `GET /jobs`、`GET /jobs/{id}`：查询作业。进程中断时未完成作业标为 interrupted，不自动重放。安装结果不代表授权、模型调用或 Foreman 适配成功。
- `GET /profiles`、`POST /profiles`：读取配置或由 Web owner 保存工具、模型和凭据引用；手工字段只在高级折叠区。`POST /profiles/{id}/activate` 按已保存的 Profile 和实际安装版本请求受限执行器激活；执行器须先确认没有在途开发任务。`POST /profiles/{id}/test` 需要 `{"confirmUsage":true}`，对当前激活项发起可能产生用量的最小调用。`/setup` 的 ready 只表示 AI 调用已验证，不代表构建、签名、设备和交付可用。
- `POST /tools/codebuddy/authorization`、`GET /authorizations/{id}`、`DELETE /authorizations/{id}`：启动、查询或取消当前固定版本 CLI 的官方账号授权；只有真实官方链接才用于本地二维码。授权与模型验证分别记录。
- `POST /tools/{toolId}/configuration`：Web owner 为 CodeBuddy Code、Qwen Code、Codex CLI、Claude Code、Gemini CLI 填写所选模型与 API Key，保存并请求激活；自定义服务地址仅 CodeBuddy、Qwen 已受控接线。五者有非交互答复适配，但仍需分别通过安装、容器验证、授权及明确发起的最小模型调用。CodeBuddy 保留已接入的官方账号授权；其他工具的官网登录只提供官方指引，不伪称已有受管登录会话。手机只展示经核实的简洁官方入口，复杂配置留 Web。WorkBuddy 不等同于 CodeBuddy CLI。
- `PUT /secrets/{reference}`：仅 Web owner 写入或轮换本机秘密，不提供明文读取 API。此存储目前依赖操作系统文件权限，并非独立密钥管理系统。
- `GET /signing/agc`：返回 AGC API Client 脱敏配置状态、自检时间/错误码与私有 Web 入口；手机只允许读取此接口，不接收密钥和项目列表。`PUT /signing/agc` 仅 Web owner 同源 CSRF 保存 `{"version":1,"clientId":"...","clientSecret":"...","projectId":""}`，或在列出项目后仅提交 `{"projectId":"..."}` 保留既有凭据。设备登记选择使用 `{"allowDeviceRegistration":true}` 或 `false`：启用时 helper 必须经固定 HDC 目标查到当前手机，浏览器不能指定设备标识；关闭不删除华为侧已有记录。`POST /signing/agc/check` 仅 Web owner 提交 `{}`，通过 Foreman 身份运行只读 AGC Connect API 检查，返回 `ready`/`selection_required` 和必要的项目 ID/名称；不创建应用、证书、设备或 Profile。

AGC 凭据由固定 root helper 写入 `/etc/harmony-node/agc-signing.json`，归 Foreman 身份所有且权限 0600。控制面只向 helper 传递保存/检查操作，不读取私有文件；helper 的安全状态记录单独写入 `/etc/harmony-node/agc-signing-status.json`（root 0600），凭据或项目选择变化使旧检查失效。状态 `ready` 表示**上次**只读检查通过，不代表当前权限仍有效，更不代表新身份已创建或新应用已安装。未配置隔离执行器时保存和检查失败关闭。不要将本机 AGC 凭据放入发布包或控制面状态目录。

设备登记默认关闭；开启时只对当时已连接的可信手机保存私有身份摘要，登记可能占用开发者调试设备名额。更换手机后需重新明确授权；更换凭据或项目会清除该授权。登记结果不确定时保留记录并通过只读设备列表核对，不盲目重发。配置参阅[本地开发与配置指南](../../../docs/development.md)。模拟和隔离验证不等于真实新应用签名与手机交付通过。

新工作室 `bootstrap-node.py --install-dependencies --wheelhouse /absolute/wheels` 只安装锁定的 Foreman Python venv，使用独立 HOME 并禁用用户 pip 配置和缓存；不要求 npm 缓存或旧 Lab DevEco CLI。旧 Lab 需要官方 CLI 时，可独立选择 `--install-lab-signing-cli --npm-cache /absolute/npm-cache`，该选项不替代 AGC 项目配置。AI 工具仍须由拥有者单独选择和授权。步骤见[Linux 工作室底层参考](../../../docs/linux-operations.md)。

安装计划固定工具、版本和完整性；客户端不能传递 shell 命令或安装路径。`createServer(config, {planExecutor, installExecutor, probeExecutor})` 为独立身份执行器提供受控注入接口。默认启动不注入执行器，安装作业会以 `E_EXECUTOR_UNAVAILABLE` 失败。部署者可在私有配置中指定受保护的 `executorConfig`；配置 `offlineCli` 时只接受受支持的工具 ID 和可选精确版本。工具安装或版本检查不等于账号授权和模型就绪。管理进程使用状态目录锁；异常锁需人工核对。

没有受管安装配方的工具，可由服务器上的 AI CLI 依据[用服务器 AI 搭建工作室与安装 CLI](../../../docs/local-ai-setup.md)协助部署。官方固定安装命令可作为后续开发受控配方的依据；安装不自动增加执行适配或注册工具。部署助手在服务器本机运行，日常云端任务独立运行。

## 新工作室单入口（候选）

`scripts/setup-node.py` 使用一个由发布者准备并经独立可信渠道核验的 JSON 清单。用户提供自己的 HTTPS 公网 origin，先检查、再执行相同清单：

```sh
python3 /absolute/path/to/release/src/public/control-plane/scripts/setup-node.py --config /absolute/path/to/setup-manifest.json --origin https://node.example.com
sudo python3 /absolute/path/to/release/src/public/control-plane/scripts/setup-node.py --config /absolute/path/to/setup-manifest.json --origin https://node.example.com --execute
```

检查只读取现有文件，不联网、不安装；若清单声明的文件尚未缓存，检查会报告 `E_INPUT_MISSING`。执行时仅从清单内明确的 HTTPS 来源获取缺失文件，要求每项有固定 SHA-256 且 `licenseAccepted` 为 `true`；不跟随重定向，不覆盖摘要不同的缓存。下载仅写入 `/var/cache/harmony-node/materials`，完成全量摘要和发布包检查后才创建账户或服务。清单本身必须先由用户独立核验；匹配清单内的哈希并不能证明清单或软件来源可信。没有明确来源、摘要或许可时先停止，不能用网络自报的哈希代替信任建立。

发布者的完整字段和缓存布局示例为 [`examples/setup-manifest.example.json`](examples/setup-manifest.example.json) 和 [`examples/runtime-manifest.example.json`](examples/runtime-manifest.example.json)。这些文件的 `.invalid` 域名、全零哈希、轮子文件名及归档根目录均为占位符，许可标记故意为 `false`，不能直接安装。发布者应提供实际的正式发布包、Node 24、JDK 17、Huawei Linux CLT/SDK、锁定的 Python wheelhouse 和 pnpm 10.28.2，逐项核对官方来源、平台 ABI、许可及摘要；runtime 子清单中路径指向同一个缓存布局，保存后其摘要再写入主清单。更新每个下载 URL、哈希及许可状态，确保主清单 `wheels` 与 wheelhouse 完全一致，最后通过可信渠道发布主清单及其独立摘要。封闭 SDK 只使用用户合法获得和授权分发的材料，示例不提供 SDK 下载地址。pnpm 内容仍须满足脚本内固定 SHA-256 与 SHA-512，不能通过改清单绕过。

执行按输入预检、runtime、管理面及离线 Python 依赖、全新 Relay、Foreman、公开无签名模板预热执行，逐阶段输出结构化 `id/status/code/next`。只在本次受保护的全新安装意图下生成 Relay CA、服务端证书和唯一 Foreman 身份；发现已有工作室或不同身份即安全拒绝，不覆盖原配对或签名。Relay 的私有 CA 密钥留在 root 私有目录；管理配置仅包含公钥信任描述。Foreman 使用受控 CLI 桥接而非预选 AI 工具，进程启动不代表 AI 已授权。重复执行相同清单会核验并复用已安装材料，冲突保留现场；异常中断后的旧版目录锁若存在需人工核查，不能盲删。

`ready` 始终为 `false`，公网 HTTPS 证书与外部两入口仍需独立验证；还需 owner 显式配置并验证 AI、AGC、手机配对与实际设备交付。候选只在隔离环境验证部分阶段，不等于全新生产云工作室已完整通过。

安装服务需要运行中的 systemd、root 和系统 Python 3.10+。在其他 Linux 发行版上按检查结果用本机软件源补齐依赖。在 Ubuntu 24.04 上，完整材料校验与首次安装身份检查后，执行阶段从已有签名 APT 源按固定包集补齐 sudo、python3-venv、SDK 图像转码组件需要的 libgl1 和 Podman 运行依赖；不会修改软件源或禁用签名校验。已安装工作室续跑仅在依赖完整时跳过 APT，缺项时安全停止。预检报告 CPU、可见内存及目标和缓存所在盘的可用空间；低于 1 GiB 时拒绝执行，此门槛不是已验证的整机配置要求。下载进度和超时有界。可选 `aiRuntime` 提供带摘要清单和 OCI 归档，校验后离线导入并以受限容器自检，不选择 AI 工具或账号。可选 `publicHttps` 声明公网 IPv4 或域名、联系邮箱或明确选择无邮箱注册、明确同意 ACME 条款与完整受信 Certbot 5.4 以上 wheelhouse；固定摘要校验后，独立入口自动申请生产证书并安装续期 timer。发行版 Nginx 包可能自动启动默认服务，仅在全新工作室安装时临时创建独占服务启动策略，已有策略拒绝覆盖；80、443 或 9443 已占用则停止。公网 IP 证书是约 160 小时短期证书，必须保持续期正常。公网 HTTPS 入站以及客户端实际信任仍须独立验证；缺少可选材料不会被视为已就绪。

### 已准备离线材料的三步安装

发布者预先提供已取得授权的离线 bundle、可信渠道提供的 `bundle-index.json` SHA-256，以及单独认证过的工作室发布包；用户不需要手工填写各个 runtime 或 wheel 散列。将 bundle 放在 root 控制、不可被其他用户写入的目录，并创建同样受控的空输出目录。以下命令中的路径、摘要和地址替换为实际值，脚本从已认证并解压的工作室发布包运行：

```sh
sudo python3 /absolute/path/to/release/src/public/control-plane/scripts/prepare-setup.py --bundle /absolute/path/to/bundle --index-sha256 <可信索引SHA256> --output-dir /absolute/path/to/output --origin https://<公网IPv4或域名> --acme-without-email --agree-acme-terms
sudo python3 /absolute/path/to/release/src/public/control-plane/scripts/setup-node.py --config /absolute/path/to/output/setup-manifest.json
sudo python3 /absolute/path/to/release/src/public/control-plane/scripts/setup-node.py --config /absolute/path/to/output/setup-manifest.json --execute
```

第一步只检查 bundle、发布包和各文件的固定摘要并生成两份主机专用清单，不安装软件、不创建账号。应先阅读并明确同意 ACME 条款；需要邮件提醒时将 `--acme-without-email` 换成 `--acme-email <有效邮箱>`。无邮箱不能收到到期、吊销或续期异常邮件。重复运行会复用内容完全一致的清单并补回中断时缺失的同一清单，遇到不同内容或链接则拒绝覆盖。第二步只读预检；第三步执行，需满足下述系统和公网条件。bundle 自身和其索引摘要都必须从可信渠道获得；材料匹配一个未经认证的索引并不证明来源可信。示例 [`examples/bundle-index.example.json`](examples/bundle-index.example.json) 只用于发布者核对格式，零摘要和文件名不是可用材料。

### 发布材料和首次配置

维护既有工作室时，可用 `scripts/package-discovery-upgrade.py --baseline <已部署归档> --baseline-sha256 <可信摘要> --output <全新local子目录>` 制作聊天发现及来源资料的限定升级包。该工具校验基线清单并只叠加列出的十个维护文件，保留基线的控制面、Relay 和应用/签名流水线；它不连接或升级服务器。按受管升级流程验证目标源码、业务静默及备份后再切换，不可用首次安装器覆盖既有配置。使用步骤见[Linux 工作室底层参考](../../../docs/linux-operations.md)。

在开发电脑的项目根目录运行 `node src/public/control-plane/scripts/package-node.cjs --output-directory <绝对输出目录>`；记录工具返回的包路径、包 SHA-256 和 sourceSHA，并通过可信渠道传递和核对。这个命令只制备个人工作室包，不安装或连接任何服务器。准备材料时按目标 CPU 架构和 Linux/Python ABI 提供：

- `package`：新生成包的绝对路径和 SHA-256；`runtimeManifest`：runtime 子清单路径和自身 SHA-256。子清单必须包括 Node 24、JDK 17、Harmony Linux CLT 三个带 `path`、`sha256`、`archiveRoot` 的归档；SDK 只从合法授权来源取得。
- `wheelhouse` 与 `wheels`：列出管理面锁定依赖的全部 wheel 文件名和 SHA-256；目录中的文件必须与列表完全相同。`pnpmDirectory` 含已固定校验的 `pnpm-10.28.2.tgz` 与 `pnpm-10.28.2.lock.json`。
- `origin` 是手机 HTTPS 入口，`browserOrigin` 是独立管理入口，可使用另一个域名或端口；留空时默认同主机 9443。`mobilePort` 默认为回环 8766。复用已有代理时省略 `publicHttps`。
- 可选 `offlineCli` 提供 `{manifest:{path,sha256},bundles:[{path,sha256},...]}`。初始化校验清单与每个归档后存入 root 私有固定目录，仅登记清单摘要，不会选择、安装或授权工具。配置离线索引后，索引没有覆盖的已支持离线工具会提示材料不可用；不配置本项时沿用在线工具选择。
- 可选 `codeartsCli:{path,sha256}` 指向合法获取的官方 Linux x64 原生包；只接受脚本固定的官方摘要，校验后存入独立 root 私有目录并登记，不自动安装或授权。
- 如需自动准备 AI 沙箱，`aiRuntime` 包含 `manifest` 与 `archive` 两个 `{path,sha256}`，manifest 的归档摘要须与主清单一致；镜像本身不包含 AI 登录或账号。
- 如需自动申请 HTTPS，`publicHttps` 包含 `identifier`、`agreeTerms`、`wheelhouse` 和 `wheels`，默认还需填写有效 `email`。如明确选择无邮箱注册，可将 `email` 设为 `null` 或省略，并设置 `registerWithoutEmail:true`；不能同时提供邮箱和无邮箱选择。`identifier` 必须与两个入口主机一致；联系方式选择和同意 ACME 条款必须由拥有者明确提供，不能替用户勾选；无邮箱不会收到证书到期、吊销或续期故障邮件，报告会保留 `W_ACME_NO_EMAIL`，应主动监控。Certbot 5.4.0 以上及所有传递依赖按目标平台提供，每个 wheel 列文件名和 SHA-256，目录不得夹杂未列文件。示例值和全零摘要只是格式演示。
- 可省略 `downloads`，预先放置全部文件；需要下载时，逐项写明与固定缓存布局对应的文件名、可信 HTTPS URL、SHA-256 和明确许可。下载不会替代对发行方和清单的独立信任核验。不要将密钥、账号或签名材料放入该清单或发布包。

首次执行前，先在实际 Linux 宿主运行 `bash src/public/control-plane/scripts/install.sh --inspect`。已有代理时分别配置手机与管理入口，并保证手机可连接 Relay TCP 9100；自动签证书时另需 TCP 80、443 和管理员可达的 9443。预检通过后，使用原清单和 origin 加 `--execute`。中断后保留安装意图、身份、证书和工作目录，只按原清单续跑。[完整部署步骤](../../../docs/workshop-setup.md#materials)

签发及本机 Nginx 配置成功仍会报告 `publicHTTPS` 的 `E_HTTPS_EXTERNAL_VERIFICATION`。需要在独立网络的客户端，使用系统信任链和目标 IP/域名分别访问 `https://<主机>/console/` 与 `https://<主机>:9443/console/`，核对证书名称、到期时间和相应手机/管理入口；不能跳过 TLS 验证，也不能把测试 CA 的 staging 证书当公信。确认续期 timer 已启用并完成真实续期演练后，才能把证书自动续期称为验证通过。HTTPS 通过不等于 AI 授权、AGC、设备接入和装机已通过。

控制服务使用受限权限的工具安装 helper，安装串行执行且不运行 npm 脚本。资源限制应结合目标主机和实际负载验证。

## 验证边界

```sh
npm --prefix src/public/control-plane test

# 已安装 Edge 的开发机：一条隔离真实服务的代表性管理台路径
node src/public/control-plane/tests/console-browser-acceptance.cjs
```

测试使用临时目录及模拟执行器，不安装外部 CLI、不访问设备或现有服务。全新空工作室的完整初始化仍需在实际环境中独立验证。
