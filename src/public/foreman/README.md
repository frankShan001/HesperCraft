# Foreman 执行模块

Foreman 是个人工作室的核心执行与会话编排服务，通过 TLS 连接 Relay，负责管理手机原生连续会话、AI 工具适配、应用创建与修改流水线、外部开源项目构建交付、源码导出以及持久任务状态同步。

## HTTPS 安装包交付

`pipeline.json` 的可选 `packageDelivery` 配置将下载和安装分为两段，格式见[本地开发与配置指南](../../../docs/development.md)。构建签名后持久化检查点，任务进入 `waiting_download` 并释放执行队列；节点重启仍保留等待。手机系统后台下载并核对文件后，用户选择安装，同一任务重新核验原签名包后继续，不重新生成或签名。安装已开始而结果不明确时禁止自动恢复。

认证工作台操作：`packages.pending {}` 返回当前手机待交付的下载描述；`packages.prepare {taskId}` 取得或更新单包授权；`packages.ready {taskId,packageId,sha256,bytes}` 仅记录手机校验回执；`packages.install {taskId,packageId}` 显式继续原任务。包 ID 绑定节点、拥有者、设备、任务和摘要；下载凭据只进入认证响应及私有账本，不能放入任务日志或 URL。HTTP 下载支持 Range/If-Range，安装继续沿用原签名和设备版本核验。

手机缓存由使用者在“配置管理 → 安装包管理”清理，删除缓存不会卸载应用。当前节点 spool 尚无自动到期回收，维护者需关注可用空间；空间保护会拒绝不足以完成交付的操作。

## 聊天发现与个人来源

网上搜索默认覆盖 GitHub、GitCode、Gitee；用户可说“只在 GitCode 搜索”，模型用 `source=web` 和 `providers=["gitcode"]` 限定平台。GitCode 使用[官方匿名类型搜索接口](https://atomgit-api-doc.atomgit.com/4.search/461.search_by_type.html)，不读取或复用中心令牌。只接收代码仓结果，按该接口字段读取本站 Star、许可和仓库更新时间，镜像导入 Star 单独展示、不合并排序；无时区的日期按接口规定的北京时间解析。必要时读取公开 README 取得功能/效果依据，选中后沿用固定版本解析和个人来源写入流程。

工厂助手可调用受控动作 `source.search` 和 `source.add`。搜索读取公共中心目录、GitHub/GitCode/Gitee 公开仓库；用户可按功能或效果指定必须出现的资料依据，选择 HarmonyOS、OpenHarmony 或两者，按相关性、总 Star 或更新时间查找。AI 负责整理查询和同义词，服务端按真实名称/简介/必要的 README 摘录筛选；不能把资料匹配当作真机效果验证。结果标明查询时间、平台分类、许可、Star/日期缺项、缓存或部分失败；“热门”只表示查询样本的当前总 Star，不是近期增量榜。中心目前没有更新时间字段，近期筛选不会把中心读取时间当作应用更新时间。

每次搜索最多返回 8 个候选，保存在该手机、拥有者和会话的聊天任务中；重启后仍可说“把第二个加入我的来源”。添加必须来自当前会话的候选，或本条用户消息明确提供的 GitHub/Gitee/GitCode 仓库根链接，并包含明确添加意图。编号与候选不符、未知候选、取消、无法解析固定提交时不添加。GitHub/Gitee 经公开提交 API 解析固定版本，GitCode 通过禁用凭据助手、禁止重定向的 HTTPS `git ls-remote` 解析 HEAD/分支/标签；GitCode 不支持解析任意非引用头部的历史提交。来源仍使用 Catalog 去重和个人作用域，默认工程目录为空；一仓多工程可明确提供相对路径。添加成功后不会自动检查、构建或安装。

搜索与版本解析显示各自进度并可取消；进入原子写入个人来源阶段后等待结果。接口超时/限流提供错误 code 与重试入口；一次联网搜索总预算 45 秒，已取得的部分结果保留。搜索服务请求固定 HTTPS API 主机、验证并固定公网 DNS 地址，不接收任意抓取地址、shell 命令、密钥或服务器管理动作。无需手机管理 grant，仍须通过既有 Relay 身份鉴权。

公开 API 依据：[GitHub 仓库搜索](https://docs.github.com/en/rest/search/search#search-repositories)、[Gitee API](https://gitee.com/api/v5/swagger)。本地关键路径见 `tests/assistant-discovery.test.cjs`。历史和完整回复读取同样保留公开仓库链接，继续隐藏本机路径与凭据。复测入口与边界见 [Devtools](../devtools/README.md)。

## 独立助手与应用任务

手机工厂助手通过 `conversation.send` 发送消息，用 `conversation.events` 获取回复和工具事件。会话绑定所选 CLI 及可恢复的工程上下文。普通消息保存在会话记录中，构建后的安装交付有单独的业务任务和设备回执。[工厂助手：连续对话与多工程隔离](../../../docs/assistant-guide.md)

工具和模型选项由 `assistant.capabilities` 返回。兼容的 v2 `kind: "chat"` 消息仍需显式 `sessionId`，其中 `appId` 只引用本条消息的应用。独立安装业务保留自己的任务与回执。应用引用作用于当前消息，切换页面或断线后应查询原会话和原安装记录。

`sessions.list` 支持标题和消息正文搜索、置顶筛选及 `beforeCursor` 最近活动分页；`sessions.pin` 最多置顶 10 项，`sessions.delete` 持久保存删除记录。删除会话保留已受理应用任务、源码和应用，后续同步不会重新公开已删会话。

通知注册仅使用已鉴权的 owner/device 范围。站内及本地提醒由 Courier 处理；云端通过独立的 `notifications` 持久队列发送官方 Push，配置路径由 `FACTORY_PUSH_CONFIG` 指定。默认缺配置时明确不可远程推送，不影响任务。配置与验证边界见 [通知模块](src/notifications/README.md)。

`npm start` 通过模块内 `src/supervisor.js` 启动固定的 `src/index.js` worker；`npm run status` 查看脱敏状态，`npm stop` 请求 supervisor 只停止它自己的 worker。停止请求绑定当前 controller PID 和私有 lock token，token 不会写入输出。控制轮询在 worker 运行时每 30 秒持久化进程 uptime 和更新时间；`controllerAlive` 与 `workerAlive` 仅对记录的 PID 做生存探测，不证明 Relay RPC、TLS 连接或鉴权健康。Supervisor 只记录固定 allowlist 中的诊断 code，不转发 worker 原始 stderr。worker 使用 TLS 连接 Relay，通过配对凭据鉴权并校验证书指纹；仅支持版本化请求和持久化任务协议，无明文回退。`FACTORY_PAIRING_FILE` 指向私有 JSON，需含 `version: 2`、`host`、`port`、`serverName`、`ca`（PEM）、`serverCertSha256`（叶证书 DER 的 SHA-256 十六进制）、`credentialId`、`token`、`ownerId`、`deviceId` 和 `role: "foreman"`。不要提交配对文件或在日志中输出其内容。

Windows 专用配置启动器为 `scripts/start-configured.ps1`，私有配置样例见 `config/foreman-runtime.example.env`。仅接受列出的相对 `local/` 路径和沙箱传输类型；启动前核对文件、现有 supervisor，并隐藏启动，日志写入 `local/logs/`。更新 manifest 和 receipt 可成对省略；新周期的 receipt 可暂不存在，但父目录必须安全且已存在。先运行 `powershell -File src/public/foreman/scripts/start-configured.ps1 -ValidateOnly` 检查配置；停止和状态仍使用上面的 npm 命令。`FACTORY_ENV_FILE` 指向 AI 配置，`FACTORY_DELIVERY_ENV_FILE` 必须独立指向 Delivery 的私有配置；否则 Delivery 会误读 AI 文件。

```powershell
$env:FACTORY_PAIRING_FILE = '私有配置文件路径'
npm --prefix src/public/foreman start
```

任务默认写入项目的 `local/jobs`，可通过 `FACTORY_TASK_DIR` 指定私人数据目录（兼容 `FACTORY_TASKS_DIR`）。任务接收后先持久化再确认；按身份和请求 ID 去重，同一请求重提不会重复运行。聊天 TASK 确认丢失后，完全相同的已受理请求即使会话已归档或应用引用后来失效，仍只返回原任务；新请求仍须通过当前会话与应用校验，已删除会话的旧任务保持隐藏，同 ID 不同内容拒绝。队列中断后保留排队任务，运行中任务标记为 `interrupted`，需检查已有产物与设备后再决定显式恢复。Windows 原子替换遭遇共享或忙错误时，最多等待 150 毫秒重试；始终保留旧快照，不删除目标绕过替换，耗尽仍报 `E_TASK_WRITE`。单进程锁防止多实例共用目录；锁损坏或恢复锁残留时需人工核实进程状态后处理。任务文件包含用户需求，应按私有数据保护。

Supervisor 只管理自己创建的一个 worker。worker 异常退出后按 1、2、4、8 秒指数退避，最高 30 秒；10 分钟内最多重启 5 次，worker 连续运行 5 分钟后重置重启预算。正常退出不会重启；配对配置、认证或 TLS pin 等固定永久错误会停止重启。Supervisor 收到 SIGTERM/SIGINT 时只停止自己的 worker，不会终止共享 Node/HDC 进程。状态和 controller lock 默认写入 `local/runtime/foreman/`，可用 `FACTORY_RUNTIME_DIR` 改写目录；`status.json` 只包含 PID、状态、重启次数、UTC 时间、单调运行时长和固定错误码，lock token 不写入状态文件。未知、损坏或无法确认 PID 的锁会保守拒绝启动；仅确认 PID 已退出后才会通过原子 recovery 门锁回收旧锁。

`AI_PROVIDER=echo` 仅支持 `kind: "chat"` 文本测试，不代表应用已生成。应用创建任务会读取 `PIPELINE_CONFIG_FILE` 指定的私有配置，默认路径为 `local/config/pipeline.json`；配置示例见 `config/pipeline.example.json`。缺少配置时返回 `E_CONFIG_PIPELINE`。受控应用支持独立身份的 `create` 和 `improve`，每个应用独立递增版本；外部源码则由 Catalog 的独立交付流水线处理，操作与验收边界见[外部项目指南](../../../docs/external-projects.md)。`improve` 必须指定同一身份下有完整业务源码散列基线的成功任务，重验基线后只把白名单业务文件复制到新工作区，上一成功版本不被覆盖。历史任务若缺基线不会伪造或自动补建，需先创建新版本。真机前台已通过受控创建与修改覆盖安装及实际版本核对；计时器主要操作在真机通过，完整五分钟到零仍需真机验证，后台持续连接尚未证明。CLI 使用 `shell: false`；API 错误不会直接回传响应正文。外部代码执行仍需隔离，当前原型不适合开放为多用户服务。

## 应用身份、源码导出与设备门禁

工作台维护独立应用身份与版本台账、会话上下文隔离、持久任务与执行步骤、任务恢复、源码查看和脱敏 ZIP 导出。旧 `personal-tool` pipeline 配置仍按单个已授权实验目标工作，不代表任意外部项目可直接签名安装。

`source.export/share` 在私有导出目录写入下载 ZIP 与元数据副本，令牌有效期为 24 小时；用户生成的源码原件仍在任务工作区。导出最多保留 16 对有效副本、合计 160 MiB，每次新导出先预留一个名额和 10 MiB。持有跨进程独占门禁时，服务只清理名称、元数据、散列、字节数及普通文件身份均核验通过的过期配对文件；未知文件、孤儿、损坏文件、链接或无法确认已退出的导出子进程会保留现场并阻止后续导出，需先人工核查。门禁不自动按年龄删除。现有有效令牌仍可下载；到期后不可下载。此清理仅针对临时下载副本，不删除任务工作区源码。

从仓库导入并成功安装的应用，导出和推送预览读取该次安装记录绑定的固定提交及工程子目录；私有仓库每次读取都重新核验当前授权。导出排除构建产物，移除构建配置中的签名配置，并检查源码中的密钥、凭据及私有路径；发现不安全内容或无法识别的二进制文件时拒绝导出。导出的是仓库固定源码，不包含隔离构建时生成的签名输入。文件路径仅支持英文字母、数字、下划线、点、连字符及目录分隔符；文件支持 UTF-8 文本及 PNG、JPEG、GIF、WebP 图片，单文件不超过 2 MiB，总量不超过 8 MiB，最多 500 个文件。

外部项目从添加、固定版本检查到独立身份签名安装的操作与边界见[外部项目指南](../../../docs/external-projects.md)。Catalog SSH 构建由 `HARMONY_SANDBOX_TRANSPORT=ssh` 选择；启用外部签名安装还需 `HARMONY_EXTERNAL_INSTALL_ENABLED=1` 与就绪的独立 Factory 签名身份、Profile 和设备授权。Foreman 与 Delivery 分别使用 `FACTORY_ENV_FILE`、`FACTORY_DELIVERY_ENV_FILE`。

同一 Foreman 进程、同一 owner/device 上，工作台的 `courier.upgrade`、`courier.status`、`courier.verify` 与应用创建、修改、续接、外部项目安装共用设备门禁。升级前若有排队或执行中的设备任务，返回 `E_DEVICE_BUSY`；验机时若有执行中的设备任务也返回该码。升级或验机命令运行期间不受理新设备任务；Delivery 回执处于 `dispatching`、`dispatched`、`verification_pending` 时，已有排队设备任务保持排队，聊天与不碰设备的检查仍可运行。门禁按受信任的本机配置读取 `COURIER_UPDATE_MANIFEST`、`COURIER_UPDATE_RECEIPT` 及回执名后缀 `.state`，核对清单 SHA；只有 `available`、已核验 `verified` 或明确 `failed` 才放行。文件缺失组合、损坏、哈希错配或路径越出 `local/` 返回 `E_UPDATE_STATE`，应在节点人工核对，不能删除状态文件来强制恢复。此门禁只覆盖经当前 Foreman 工作台发起的操作，不协调独立 CLI 或另一执行进程；真机并发交付尚未验收。

本模块测试：`node --test src/public/foreman/tests/*.test.cjs`。测试替身不证明真实 TLS 部署、AI、构建、签名或设备安装可用。


使用 SSH 设备交付时，Foreman 可通过 `FACTORY_ENV_FILE` 选择 AI 配置，并以 `FACTORY_DELIVERY_ENV_FILE` 单独选择 Delivery 的私有 SSH 配置；两者均不应输出到日志。

同一 owner/device 的同包较新成功版本（包括仅有 result 的历史记录）会令旧修改返回 `E_IMPROVE_BASE_STALE`，旧交付续接返回 `E_RESUME_SUPERSEDED`。受理及执行前均复核，实时和同步快照使用一致的可操作状态；客户端只对最新版本提供修改入口；版本高水位独立于消息裁剪并持久化，旧数组历史仍可读取。配置不允许多个 appId 绑定同包，避免版本台账重复。既有 `personal-tool` 受控流水线仍针对单个已授权实验应用；多应用独立身份和会话工程隔离由各自工作区机制维护。

## 显式恢复已验签交付

创建任务在签名核验后、设备传输前持久化产物检查点。若任务失败或执行端中断，且检查点证明安装尚未开始，任务快照的 `deliveryResumable` 为 true；该标志只表示可以尝试恢复，真正恢复前仍须通过工作区路径、文件大小与 SHA256、签名证书、应用身份及原任务版本台账复核。恢复请求经已鉴权的设备发送 `RESUME`，复用同一任务，不重新生成或构建；重复请求在排队或执行中只返回当前状态。

一旦安装阶段可能已开始，禁止自动重装并返回 `E_RESUME_UNCERTAIN`，需先核实设备实际状态。旧任务缺少完整检查点时同样不可续接；签名身份没有配置证书固定值时不能标记为可续接。此能力的自动测试使用替身，真实设备续接尚需单独验收。

构建进程失败且诊断中含受支持的 ArkTS 编译错误代码时，最多进行一次自动回修；仅把固定格式错误代码和允许的业务源码提供给模型，不传原始日志、签名配置或私有路径。回修沿用相同文件白名单；缺少可信编译代码、启动失败或超时均不会自动回修。真机修改覆盖安装已有记录；自动回修与交付续接仍需分别进行真机验收。

版本台账采用跨进程锁与原子替换，文件先同步再提交；仅当进程已明确不存在时自动回收版本锁；进程仍在、无权限确认、锁损坏或恢复门锁残留时会安全拒绝，需核实后处理，避免重复分配版本。预检脚本 `node src/public/foreman/scripts/preflight_improve.js` 需显式配置真实 AI 和实验签名身份；它在独立运行目录使用独立版本台账执行真实生成、构建与验签，设备交付为替身，不会安装手机，也不证明按钮功能。

CLI 默认 `AI_INPUT_MODE=argument`，Windows 参数提示超过保守长度时返回 `E_AI_INPUT_LIMIT`。对支持 `-` 从标准输入读取提示词的工具，可设 `AI_INPUT_MODE=stdin`：提示不进入参数列表，UTF-8 输入限 128 KiB，超限或写入失败明确报错，不截断。API 适配器不受该设置影响。

## 大历史同步与背压

任务同步使用按序号排序的稳定轻量快照，每 16 条等待该设备确认后继续；尾批不足 16 条无需等待确认即可发送同步完成。同步中实时任务更新按任务合并后按序发送，避免跳过历史；后续同步会取消旧一轮。发送遇到背压时等待连接恢复，若确认超时（30 秒）或有界缓冲溢出，本轮停止且不发送同步完成，也不会删除持久任务；客户端需重新发起同步。短历史不要求新协议或额外确认。
