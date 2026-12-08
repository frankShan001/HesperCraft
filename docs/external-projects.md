# 外部开源项目与代码托管同步

<p><strong>简体中文</strong> · <a href="en/external-projects.md">English</a></p>

> [!NOTE]
> 无论是「发现」页里已被长庚开物收录的作品，还是你自己从 GitCode、GitHub、Gitee 找到并添加进「我的应用」的鸿蒙仓库，**源码检查、隔离编译、自有身份签名与装机都在你自己的云端工作室里完成**。连接个人代码托管账号后，还可以把自制或修改的应用同步保存到自己的仓库。

---

## 一、添加并安装外部开源项目

> **`操作位置`**　📱 鸿蒙手机 → `快递员 → 应用发现 / 我的应用`

### 1. 添加仓库与只读源码检查
1. 在 **`「应用发现」`** 挑选作品，或在 **`「我的应用」`** 右上角点 **`「＋」`** 填入仓库地址（一仓多工程时可选填工程子目录）。收藏时不必手填提交号，工作室会在检查和构建时自动锁定当时的源码提交。
2. 打开作品详情，核对源码仓库、提交号（`commit`）、工程目录与开源许可证，执行**源码静态检查（inspect）**——这一步仅为只读扫描，**不会**运行仓库里的构建脚本。
3. 查看检查结果：仅当扫描完整（`scope.complete`）且无阻断项（`blocker`）时才能继续安装。

> [!WARNING]
> - 结果若含待确认提示（`review`）或权限显示为 `unknown`（表示**尚未核实**，而非“无需权限”），请结合项目用途自行判断是否继续。
> - 每次切换提交号或工程子目录后，都需重新检查一次。静态扫描与容器隔离能拦截常见风险，但开源仓库及其构建脚本始终属于第三方代码，不能替代你对来源的判断。

### 2. 云端隔离构建、签名与装机
核对无误后点击 **`「安装」`**，工作室按顺序完成四步流水线：

| 阶段 | 执行内容 |
| :---: | :--- |
| **1. 隔离编译** | 在受限隔离容器中拉取该固定提交源码，执行无签名编译 |
| **2. 产物校验** | Foreman 流式校验编译产物（`HAP`）的 `SHA-256` 散列 |
| **3. 自有签名** | 使用你工作室配置的 AGC 开发者身份，分配独立包名与调试 Profile，签名并通过官方 SDK 工具验签 |
| **4. 装机核验** | 下发安装包至手机，装完后读回手机实际生效的包名与版本号——一致才标记为 **`安装成功`** |

> [!TIP]
> 外部开源项目在你的工作室里拥有独立的本地应用身份，**既不改动原开源仓库，也不覆盖「快递员」自身签名身份**。

### 3. 常见错误码与处理办法

<details open>
<summary><strong>🔎 展开 / 收起错误码速查表</strong></summary>

<br>

| 错误码 / 状态 | 含义与处理建议 |
| :--- | :--- |
| `E_SOURCE_INSPECT_REQUIRED` | 当前版本尚无有效检查记录，或存在阻断项。查看详情页检查报告，修正仓库、提交号或子目录后重检。 |
| `E_EXTERNAL_INSTALL_UNAVAILABLE` | 工作室未开启外部项目安装能力。检查配置 `HARMONY_SANDBOX_TRANSPORT=ssh` 与 `HARMONY_EXTERNAL_INSTALL_ENABLED=1`。 |
| `E_EXTERNAL_INSTALL_BUSY` | 该应用已有运行中的安装任务，等待其完成后再操作。 |
| `E_EXTERNAL_INSTALL_UNCERTAIN` | 已进入装机阶段但连接中断。先看手机桌面是否已装好并核对 **`「安装记录」`**，切勿盲目重复点安装。 |
| `E_EXTERNAL_CLEANUP` / `cleanupPending` | 应用已成功装机并核验通过，仅临时签名目录未清理完。无需重装，在工作室处理清理提示即可。 |
| `E_SANDBOX_TIMEOUT` / `E_SANDBOX_COMMAND` / `E_SANDBOX_UNAVAILABLE` | 隔离容器编译超时、报错或环境未就绪。打开安装记录查构建日志，排查工程兼容性或沙箱状态。 |
| `E_DEVICE_OFFLINE` | 开始安装前手机调试通道未就绪。确认手机与工作室连接正常后重试。 |
| `E_EXTERNAL_SIGN_UNCERTAIN` / `E_SIGNING_VERIFY` | 签名结果待确认或 SDK 验签未通过。先到管理台核对 AGC 签名项目、设备登记与证书配额，不要强行反复重试。 |

</details>

---

## 二、连接代码托管账号与同步源码

个人工作室支持连接你自己的 **GitCode、GitHub 或 Gitee** 账号（通过个人访问令牌 PAT，凭据**仅保存在你自己的工作室**）。手机 **`「源码与更新」`** 支持输入 `owner/repository`（如 `shansjl/HesperCraft`）手动查找，也可直接从 **`「我的仓库」`** 选择。

### 1. 在工作室管理台连接账号

> **`操作位置`**　🌐 电脑浏览器 → `工作室管理台 → 连接管理 → 代码托管`

在对应平台输入框粘贴个人访问令牌（PAT），点击 **`「连接 GitCode / GitHub / Gitee」`**。系统会自动只读校验账号身份与仓库列表，并在账号卡片下显示最近校验时间与权限说明。

| 平台 | 推荐权限勾选（最小够用原则） | 官方创建说明 |
| :--- | :--- | :--- |
| **GitHub** | Classic token：仅公开仓选 `public_repo`，含私有仓选 `repo`（有效期建议 `90 days` / 测试 `7 days`，**不要**勾选 `delete_repo`、`user`、`project`、密钥或账单等无关项）；Fine-grained token：授权指定仓库 `Contents: Read and write`，按需加 `Issues` / `Pull requests` | [Scopes 说明](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) · [PAT 文档](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) |
| **GitCode** | 勾选用户身份读取、项目/Repository 读写，以及用于提建议和收录申请的 `Issue` / `PR` 权限 | [GitCode 访问令牌说明](https://docs.gitcode.com/docs/help/home/user_center/security_management/user_pat/) |
| **Gitee** | 勾选 `user_info`（身份核对）与 `projects`（仓库操作），按需增加 `issues`、`pull_requests` | [Gitee 官方接口文档](https://gitee.com/api/v5/swagger#/) |

> [!TIP]
> **令牌到期轮换**：在官网生成新令牌后，回到管理台原账号卡片点 **`「更换令牌」`** 即可，已有应用与仓库绑定保持不变。

### 2. 手机上的日常仓库操作

> **`操作位置`**　📱 鸿蒙手机 → `快递员 → 我的应用`

| 你想做什么 | 操作路径与说明 |
| :--- | :--- |
| **从仓库安装应用** | `我的应用 → ＋ → 添加开源仓库` → 从代码托管账号选仓库、分支/提交与子目录，锁定提交后检查并安装。 |
| **保存自制应用源码** | `应用详情 → 源码与更新` → 选已有仓库或新建公开/私有仓，预览变更后推送。系统自动剥离签名配置并拦截私钥或超限文件（单文件 `≤ 2 MiB`、总量 `≤ 8 MiB`、最多 `500` 个文件）。 |
| **接收电脑上的修改** | 电脑推送代码后，在手机点 **`「检查远端更新」`**，选中新提交按原应用身份编译并覆盖升级。 |
| **给开源作品提建议** | 作品详情页点 **`「提建议」`**，写明复现步骤或想法，预览后提交 Issue 到原仓库，并在 `我的应用 → 建议与投稿` 跟踪回复。 |
| **发布并申请收录** | 应用详情打开 **`「发布与收录」`**，先保存源码到你有写权限的 GitCode 公开仓，即可一键预览并提交首次收录或撤回申请（详见 [作品发布与目录收录指南](app-submission.md)）。 |
