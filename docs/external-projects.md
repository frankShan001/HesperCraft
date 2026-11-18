# 外部开源项目与代码托管同步

无论是从「发现」页看到的长庚开物已收录作品，还是你自己从 GitCode、GitHub、Gitee 找到并添加进「我的应用」的开源鸿蒙仓库，最终的源码检查、隔离编译、签名和安装都在你自己的云端工作室里完成。你还可以连接自己的代码托管账号，把在工作室里创作或修改的应用同步保存到自己的仓库。

---

## 一、添加并安装外部开源项目

### 1. 添加项目与源码检查

1. 在「应用发现」里挑选感兴趣的作品，或者在「我的应用」右上角点「＋」填入仓库地址（多工程仓库可选填工程子目录）。收藏时不必手填提交号，工作室会在检查和构建时自动锁定当时的源码版本。
2. 打开作品详情，核对源码仓库、提交号（commit）、工程目录和开源许可证，执行源码静态检查（inspect）。这一步只做只读静态扫描，不会运行仓库里的构建脚本。
3. 查看检查结果：只有扫描完整（`scope.complete`）且没有阻断项（`blocker`）时才能继续安装。如果结果中有待确认提示（`review`）或未声明权限（显示为 `unknown`，代表尚未核实而非“无需权限”），请结合项目用途判断后再决定是否安装。

每次切换提交号或工程子目录后，都需要重新做一次检查。请注意，开源仓库及其构建脚本始终是第三方代码，静态扫描和容器隔离构建能帮你拦截常见风险，但不能代替你对代码来源的判断。

### 2. 构建、签名与装机

核对无误后，在手机页面点击「安装」，你的工作室会自动完成后续流水线：
1. 在受限隔离容器中拉取该固定版本的源码并执行无签名编译；
2. Foreman 流式校验编译产物（HAP）的 SHA-256 散列；
3. 使用你工作室配置的 AGC 开发者身份，为该应用分配独立的包名与调试 Profile、完成签名并通过官方 SDK 工具验签；
4. 将安装包传送到手机，安装完成后核对手机上实际生效的包名与版本号。只有手机真机读回版本一致，任务才会标记为安装成功。

外部开源项目在你的工作室里会拥有独立的本地应用身份，既不会改动原开源仓库，也不会覆盖「快递员」自身的签名身份。

### 3. 常见错误码与处理办法

| 错误码 / 状态 | 是什么意思 & 怎么处理 |
|---|---|
| `E_SOURCE_INSPECT_REQUIRED` | 当前源码版本还没有完整的有效检查记录，或者存在阻断项。先在详情页查看检查结果，修正仓库、提交号或子目录后重新检查。 |
| `E_EXTERNAL_INSTALL_UNAVAILABLE` | 工作室尚未开启外部项目构建安装能力。请检查工作室配置中的沙箱与外部安装开关（`HARMONY_SANDBOX_TRANSPORT=ssh`、`HARMONY_EXTERNAL_INSTALL_ENABLED=1`）。 |
| `E_EXTERNAL_INSTALL_BUSY` | 同一个应用已经有正在运行的安装任务，等当前任务跑完再操作即可。 |
| `E_EXTERNAL_INSTALL_UNCERTAIN` | 上一次安装已经进入装机阶段，但连接中断导致结果未确认。请先在手机桌面上看看应用是否已经装好、核对「安装记录」里的实际版本，不要盲目重复点安装。 |
| `E_EXTERNAL_CLEANUP` / `cleanupPending` | 应用其实已经装机成功并核验通过，只是工作室清理临时签名目录时未完成。无需重新安装应用，在工作室处理清理提示即可。 |
| `E_SANDBOX_TIMEOUT`、`E_SANDBOX_COMMAND`、`E_SANDBOX_UNAVAILABLE` | 隔离容器编译超时、构建报错或容器环境未就绪。可打开安装记录查看具体构建日志，排查工程兼容性或工作室沙箱状态。 |
| `E_DEVICE_OFFLINE` | 开始安装前手机调试通道未就绪。确认手机与工作室连接正常后再重试。 |
| `E_EXTERNAL_SIGN_UNCERTAIN` / `E_SIGNING_VERIFY` | 签名申请结果待确认或官方 SDK 验签未通过。请先在工作室管理台核对 AGC 签名项目、设备登记状态与证书配额，不要强行反复重试。 |

---

## 二、连接代码托管账号与同步源码

个人工作室可以连接你自己的 **GitCode、GitHub 或 Gitee** 账号（通过个人访问令牌 PAT，凭据只保存在你自己的工作室里）。手机「源码与更新」手动查找支持输入 `owner/repository`（如 `shansjl/HesperCraft`），也可以直接从「我的仓库」列表中选择。

### 1. 在工作室管理台连接账号

打开工作室 Web 管理台的 **连接管理 → 代码托管**，在对应平台输入框中粘贴个人访问令牌（PAT），点击“连接 GitCode / GitHub / Gitee”即可。连接或更换令牌后，系统会自动只读核验账号身份与仓库列表，并在账号卡片下展示最近校验时间和可展开的权限说明。

#### GitHub 令牌创建与权限勾选建议

官网入口为 **Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token (classic)**（或使用仅授权指定仓库的 **Fine-grained token**，授予 `Contents: Read and write` 及按需 `Issues` / `Pull requests`）：
- **有效期（Expiration）**：日常使用建议选 **90 days**，临时测试选 **7 days**，不建议使用永不过期。
- **权限（Scopes）**：仅操作公开仓勾选 **`public_repo`**；需要访问或创建私有仓勾选 **`repo`**（勾选 `repo` 后其子项自动勾选属正常现象）。无需额外勾选 `delete_repo`、`user`、`project`、SSH/GPG 密钥或组织账单等无关权限（详见 [GitHub Scopes 官方说明](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) 与 [PAT 管理文档](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)）。

#### GitCode 与 Gitee 权限建议

- **GitCode**：按官网分类勾选用户身份读取、项目/Repository 读写（以及用于提交建议和收录申请的 Issue / PR 权限）。详见 [GitCode 创建访问令牌说明](https://docs.gitcode.com/docs/help/home/user_center/security_management/user_pat/)。
- **Gitee**：勾选 `user_info`（核对身份）与 `projects`（仓库操作），按需增加 `issues`、`pull_requests`（详见 [Gitee 官方接口文档](https://gitee.com/api/v5/swagger#/)）。

当令牌到期需要轮换时，在官网生成新令牌后回到管理台原账号卡片点“更换令牌”即可，已关联的应用与仓库绑定保持不变。

### 2. 手机上的日常仓库操作

- **从仓库安装应用**：我的应用 → `＋` → 添加开源仓库 → 从代码托管账号选择仓库、分支/提交及工程子目录，解析为固定提交后即可检查、编译并安装。
- **保存自制应用源码**：应用详情 → 源码与更新。可选择已有仓库或新建公开/私有仓库，查看源码变更预览（系统会自动剥离签名配置并拦截私钥或超限二进制文件，单文件不超过 2 MiB、总量不超过 8 MiB、最多 500 个文件），确认后推送到远端。
- **接收电脑上的修改**：在电脑上修改仓库代码并推送后，在手机点「检查远端更新」，选中新提交即可按原应用身份编译并覆盖升级。
- **给开源作品提建议**：在作品详情页点「提建议」，写明问题或改进想法，预览后直接提交 Issue 到原仓库，并可在「我的应用 → 建议与投稿」中跟踪回复。
- **发布并申请收录**：在应用详情打开「发布与收录」，先将源码保存到你有写权限的 GitCode 公开仓库，即可一键预览并提交首次收录、更新或撤回申请（详见[作品发布与目录收录指南](app-submission.md)）。
