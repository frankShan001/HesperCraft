# 开发工具模块

统一维护工作区结构检查、跨模块集成测试、配置样例与资产工具。

```powershell
npm --prefix src/public test
npm --prefix src/public run check
npm --prefix src/public/devtools run doctor
```

`scripts/test.js` 启动本模块 `tests/integration/`，使用 Python 标准库、Node、临时端口、模拟手机和 Echo；Delivery 操作使用替身 SSH。`scripts/check-layout.js` 约束源码归属和英文路径，同时检查 Node 语法与本地文档链接。

配置样例为 `config/factory.env.example`，首次复制到工作区 `local/config/factory.env`，不能覆盖已有真实配置。

首次上手与本地开发配置按 [`docs/development.md`](../../../docs/development.md) 操作。只读 doctor 支持 `--profile local|own-node --json`；自有节点 profile 只检查必要路径与权限元数据，不连接服务或设备。无凭据样例集合可显式生成到新目录：

```powershell
node src/public/devtools/scripts/onboarding/doctor.cjs --profile local --write-example local/onboarding/local
node src/public/devtools/scripts/onboarding/doctor.cjs --profile own-node --write-example local/onboarding/own-node
```

doctor 的 Windows ACL / POSIX owner 与 mode 检查只报告聚合结果。Windows 私有 ACL 辅助脚本默认只预览；只有维护者审阅输出后显式传 `-Apply` 才会改动，详见 [`docs/development.md`](../../../docs/development.md)。该脚本不读取配置或签名材料内容，不处理 owner，也不跟随 reparse/hardlink。

Windows 检查包含仅供子项继承的 GenericRead/GenericWrite/GenericAll ACE；即使目录本身的普通读写检查通过，这类规则也可能让新建的状态文件获得宽泛权限。修复时先对明确目录预览，再用 `-NoRecurse -Paths <local/目录>` 处理目录自身并新建短文件验证继承结果。`ReadAndExecute` 报宽泛读取，不误报写入；`FullControl` 同时计入读写。运行中原子替换的文件可能保持未保护 DACL，但新文件不应再继承宽泛规则。

`assets/generate_logos.py` 是可选的资产生成工具，需要 `requirements-assets.txt` 中的依赖；运行会从图标母版生成 Courier 与 dice 工程所需的运行图标资源。

## 持续运行与故障注入

`soak/reliability.py` 使用临时 CA、真实本机 TLS Relay / Foreman / TaskStore 和延迟 Echo，周期断开客户端、重启服务、重复请求，并在收到持久化后的 running TASK 时注入进程崩溃。它不调用真实 AI、构建、签名或设备。输出目录必须尚不存在，避免覆盖原始证据：

```powershell
Push-Location src/public/devtools
py -m soak.reliability --seconds 14400 --interval 20 --output ../../local/soak/my-four-hour-run
py -m soak.audit ../../local/soak/my-four-hour-run
Pop-Location
```

审计检查已受理请求、事件序号、终态和重复运行记录；它不会把原轮的失败改为成功。崩溃可能发生在落盘之后、调用 Provider 之前，因此日志调用数少于 running 记录不能证明数据丢失；调用数和完整性分别报告。`sourceSegments` 记录实际重启加载的源码，不把多个版本拼成最终版本的四小时结果。

`soak/native_tunnel.py` 需要显式指定 HDC、目标与 `--replace-lab-app`，设备自报不是 emulator 就拒绝；它会替换该模拟器的已授权实验应用。`--loopback-echo-fixture` 明确使用模拟设备本地服务，只验证真实 Courier / TLS / TCP 字节通路，不能代表 HDCD RPC。`--enroll-via-local-hdc` 在此基础上测试真实公钥与密文 HDC 交换，SSH Registry 使用隔离文件适配器。`--verify-endpoint-close` 验证本地端点关闭与新会话恢复。

`tests/task_store_windows_smoke.py --output local/logs/windows-sharing-smoke.json` 从项目根执行，仅在 Windows 的独立临时 TaskStore 中用真实共享句柄阻止文件替换，再释放句柄核对落盘；不读取生产任务。

## 真实 CodeBuddy 聊天发现验证

显式命令调用已有个人节点上已授权的 CodeBuddy，当前适配对应既有安装目录和 Node.js 24.22.2。SSH 仍使用 Delivery 的本机私有配置、known_hosts 与指纹核验，不复制模型凭据。脚本只请求真实推理；新增 Foreman/Catalog 代码及个人来源数据在本地独立目录运行，不部署服务，不操作手机，不触发构建、签名、安装或中心推荐。模型调用会正常更新节点 AI 状态缓存及模型自身运行数据，可能产生模型用量。

```powershell
node src/public/devtools/scripts/check-discovery-codebuddy.cjs --run --output local/generated/codebuddy-discovery/my-run
```

输出目录必须是尚不存在的 `local/` 子目录。依次发送搜索 GitCode、按动画效果筛选、加入第二个结果的自然语言消息；全程调用真实 CodeBuddy 生成动作，使用真实公开搜索和本地 TaskStore/Catalog，不注入或补造模型动作。检查前两轮未增加来源、第三轮固定提交与选中仓库一致、磁盘记录确实存在且只产生聊天任务。保留 `model-calls.json`、`receipt.json` 及独立运行数据用于复核；此验证不覆盖手机界面或 Relay TLS 传输。执行前后还应只读核对云节点配置和服务进程，不能把正常推理状态更新误报成配置变更。

## 已部署手机的聊天发现验收

`tests/phone_discovery_flow.py` 通过已有 SSH/HDC 目标操作真实快递员界面，创建独立验收会话，发送三条自然语言消息，并将最新动画效果筛选列表的第二个仓库加入当前拥有者的个人来源。这会新增聊天与一个来源，可能产生模型用量；需先取得用户对真实手机及来源写入的授权。运行前工作室须已部署聊天发现模块且启用真实 CodeBuddy。

```powershell
py src/public/devtools/tests/phone_discovery_flow.py --run --output local/generated/discovery-phone/my-run
```

输出目录必须尚不存在。保留三轮截图、布局和任务回执，核对前两轮不写入来源、第三轮选中项/固定提交/磁盘记录一致、手机“我的来源”可见，并比对原任务、应用及来源记录。不会提交源码检查、构建、签名、安装或中心投稿；不会删除原会话或草稿，也不会用接口代替手机发送动作。

## 公开源码导出

公开文件由逐文件清单管理，使用 `node src/public/devtools/scripts/export-public.cjs --check` 检查，使用 `--output ABS` 导出到全新目录。说明见[本地开发与开源发布规范](../../../docs/development.md#三公开文件清单与源码导出)。
