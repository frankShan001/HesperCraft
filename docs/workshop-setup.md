# 首次部署与手机接入

本文介绍如何从零手动搭建一台属于你自己的云端工作室，并把鸿蒙手机接入进来。如果你电脑上有能操作终端的本地 AI 助手，也可以直接把[本地 AI 部署与初始化指南](local-ai-setup.md)交给它代劳。手机已经连上工作室的读者，请直接看[手机使用指南](user-guide.md)。

## 开始前准备

- **云服务器**：一台绑定固定公网 IPv4 的全新 Ubuntu 24.04 LTS（x86_64）云服务器，至少 **2 核 CPU、2 GB 内存**，预留至少 20 GB 可用磁盘。
- **鸿蒙手机**：建议使用 HarmonyOS 6.1.1 或更高版本。
- **开发者与 AI 账号**：一个用于 AGC 应用签名的华为开发者账号（可在下方第 3 步边看边注册），以及一个用于工作室编码的 AI 账号（首推**华为云码道 CodeArts CLI**，也可选 **CodeBuddy CLI**）。

## 1. 安装云端的应用工厂

<a name="materials"></a>

### 在云服务器上从 Git 部署

通过 SSH 登录你新准备的 Ubuntu 24.04 x86_64 服务器，依次执行以下命令克隆仓库并安装基础工具：

```sh
sudo -i
apt-get update
apt-get install -y git ca-certificates python3-pip skopeo
git clone https://gitcode.com/shansjl/HesperCraft.git /root/HesperCraft
cd /root/HesperCraft
git rev-parse --short HEAD
```

**准备华为命令行编译工具**　前往华为官网下载适用于 Linux x86_64 的 Command Line Tools（内置工程面向 HarmonyOS 6.1.1 / API 24，安装脚本会自动配好配套的 Node.js、JDK 17、Python 依赖、Hvigor 所需的 pnpm 10.28.2、码道 CLI 和 AI 容器运行镜像）。下载后保留原始归档包，并记下官网页面提供的 SHA-256 校验值；如果下载页需要浏览器登录，可以在电脑上下载好再传到服务器。[华为下载中心](https://developer.huawei.com/consumer/cn/download/) · [命令行工具获取说明](https://developer.huawei.com/consumer/en/doc/harmonyos-guides/ide-commandline-get/)

**配置安全组与防火墙**　确保固定公网 IPv4 已绑定到该服务器（若使用域名，先将域名解析到该 IP）。在云厂商控制台（例如华为云 ECS 实例的“更多 → 网络/安全组 → 安全组规则配置”）中按下表放行入方向端口；如果服务器开启了主机防火墙（如 UFW），也需同步放行。修改 SSH 规则前请保持当前终端不要关闭，另开一个窗口确认能正常登录。

| 入站协议与端口 | 何时放行 | 安全组来源与用途 |
| --- | --- | --- |
| TCP 80 · HTTP | 安装及自动续期 | `0.0.0.0/0`（所有 IPv4）。用于证书机构访问 HTTP-01 验证路径，签发后继续保留以便自动续期。 |
| TCP 443 · HTTPS | 标准工作室 | 允许手机所在网络的公网出口（需要在任意移动网络下使用时可填 `0.0.0.0/0`），供快递员接入、领取授权和下载安装包。 |
| TCP 9100 · TLS | 标准工作室 | 与 443 相同。快递员通过此端口连接 Relay，与工作室收发消息和交付数据。 |
| TCP 9443 · HTTPS | 配置及管理 | 仅管理员当前公网 IP`/32` 或可信管理网段。用于浏览器打开工作室管理台；若改用手机浏览器管理，也需放行手机网络出口。 |
| TCP 22 · SSH | SSH / SFTP 运维 | 仅管理员公网 IP`/32` 或运维网段（如有自定义 SSH 端口请按实际端口放行）。 |
| UDP 500、UDP 4500 | 仅独立 VPN 首装 | 允许手机所在网络访问（500 用于 IKEv2 协商，4500 用于 NAT 穿越）。采用电脑 USB 首装时无需开放。 |

### 生成配置并安装

回到服务器的 root 终端，填入编译工具路径、官网 SHA-256、服务器公网地址和证书联系邮箱，运行准备脚本。首次运行会联网下载所需组件并自动完成安装预检（再次运行时会自动复用已准备好的材料）：

```sh
cd /root/HesperCraft
read -rp '华为 Linux Command Line Tools 文件路径：' CLT
read -rp '华为官网提供的 SHA-256：' CLT_SHA
read -rp '服务器公网 IPv4 或域名（不含 https://）：' NODE_HOST
read -rp '证书联系邮箱：' ACME_EMAIL
python3 src/public/control-plane/scripts/setup-from-git.py \
  --clt "$CLT" --clt-sha256 "$CLT_SHA" --origin "https://$NODE_HOST" \
  --acme-email "$ACME_EMAIL" --agree-acme-terms
```

看到预检通过后，在同一目录下执行正式安装命令（如果中途因网络等原因中断，排除故障后用同一条命令即可接着跑）：

```sh
python3 src/public/control-plane/scripts/setup-node.py \
  --config /root/harmony-install/output/setup-manifest.json --execute
```

安装完成后，用获准访问管理端口的浏览器打开 `https://你的工作室地址:9443/console/`。如果需要在受限网络环境使用预先准备好的离线材料包，请参考[离线三步安装说明](../src/public/control-plane/README.md#已准备离线材料的三步安装)。

> **连不上管理台或手机？** 可以在服务器上运行 `sudo ss -lntup` 看看对应端口是否已在监听，并用 `sudo ufw status verbose` 检查主机防火墙：证书签发失败先查公网 IP 与 80 端口，管理台打不开查 9443 端口和管理员来源 IP，手机已获批但连不上工作室查 9100 端口。8765、8766、7101 是服务器内部回环端口，无需对外放行。

[华为云官方图解 · 配置安全组规则](https://support.huaweicloud.com/usermanual-ecs/zh-cn_topic_0030878383.html) · [Let’s Encrypt · HTTP-01 验证与防火墙要求](https://letsencrypt.org/docs/integration-guide/)

## 2. 登录管理台

浏览器 · 工作室管理台

1. 打开管理台地址，输入初始管理密码 `666666`，点「登录」。
2. 设置你自己的新密码（8–128 个字符），点「保存密码并开始初始化」。
3. 页面会自动进入六步初始化向导：应用签名、连接 AI、手机接入和可选通知都在同一个页面内按顺序完成，点「下一步」即可推进（中途刷新或重新登录会自动回到上次所在的步骤）。全部配好后点「进入总览」。

![首次登录时输入初始管理密码的位置](assets/user-guide/workshop-login.jpg)

## 3. 配置自己的华为开发者账号

浏览器 · 初始化向导 → 应用签名

1. 注册并登录你自己的[华为开发者账号](https://developer.huawei.com/consumer/cn/)，完成实名认证。后续制作和安装的应用都会挂在你自己的账号名下。
2. 在华为 AppGallery Connect（AGC）控制台创建一个具备应用、证书、设备和调试 Profile 管理权限的 API 客户端，获取对应的 `Client ID` 和 `Client Secret`（详见下方[官方创建 API 客户端教程](https://developer.huawei.com/consumer/cn/codelab/AGCPreparation-connectapi/)）。
3. 回到向导的「应用签名」步骤，填入 `Client ID` 和 `Client Secret`，点「保存 API Client 凭据」；接着点「只读检查并列出项目」，选中你自己的项目并保存。

> 提示：这里的凭据仅用于向华为申请调试签名，与 AI 账号互不相干。下方的「允许登记当前已配对手机」现在先不用勾选，等第 6 步把手机连上工作室后再回来开启即可。

[华为开发者联盟：注册或登录账号](https://developer.huawei.com/consumer/cn/) · [华为官方：创建 API 客户端](https://developer.huawei.com/consumer/cn/codelab/AGCPreparation-connectapi/) · [华为官方：调试 Profile 与设备绑定](https://developer.huawei.com/consumer/cn/doc/doccenter-getting-started/agc-help-debug-profile-0000002248181278)

## 4. 构建并首次安装快递员

手机首次装机 · 二选一

**方式 A：通过工作室首接页面安装（已部署专用首接邀请时）**
用手机浏览器扫码打开自己工作室的 `/first-connect/` 页面，按页面提示操作：
- 让手机连上 Wi-Fi，从首接页下载 CA 证书并在手机系统设置中安装；然后在系统设置里搜索“VPN”，新增一条 IKEv2 VPN 配置，照页面提示填好服务器地址、IPSec 标识、用户名和密码，选中刚装好的 CA 证书并连接。
- 打开手机「开发者选项 → 无线调试」，把当前显示的端口号填回首接网页，点「连接手机」，并在手机弹窗中勾选信任授权。
- 等页面显示签名与编译就绪后，点一次「安装快递员」，装好后即可在手机桌面打开快递员。

**方式 B：用电脑 DevEco Studio 和 USB 数据线首次安装（通用备选）**
如果你只有标准工作室环境，可以用电脑上的 DevEco Studio 编译快递员并装到手机上，后续日常使用就不再需要连电脑了：
- 在电脑上下载安装华为官方 [DevEco Studio](https://developer.huawei.com/consumer/cn/deveco-studio/)。
- 克隆或下载本项目源码，在 `src/public/courier` 目录下将 `build-profile.example.json5` 复制为 `build-profile.json5`，然后用 DevEco Studio 打开 `src/public/courier` 目录。把 `AppScope/app.json5` 里的 `bundleName` 改成你自己账号下的包名。
- 用 USB 数据线连接手机，开启手机开发者选项和 USB 调试，在手机弹窗中确认信任电脑。
- 在 DevEco Studio 中打开 `File → Project Structure → Project → Signing Configs`，使用你自己的华为开发者账号完成[自动签名](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-signing-auto)（或填入已有的证书和包含该手机的调试 Profile）。
- 点击顶部运行按钮（Run），编译并将快递员安装到手机上。请妥善保留生成的签名文件，日后升级客户端时继续沿用同一签名身份。

[华为官方：下载 DevEco Studio](https://developer.huawei.com/consumer/cn/deveco-studio/) · [华为官方图文教程：自动签名](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-signing-auto)

## 5. 连接 AI

浏览器 · 初始化向导 → 连接 AI

1. 在向导的「连接 AI」步骤中选择你想使用的 AI 工具。如果工具尚未安装且内置了受管安装配方，点「生成固定版本安装计划」，确认版本后点「确认安装此版本」即可自动安装。
2. 安装完成后，按下表配置对应的账号凭据或模型服务。
3. 选好工具和模型后，按页面提示运行一次最小调用验证（会实际调用一次模型，请确认用量提示），验证通过后点「设为当前」启用。

| AI 工具 | 怎么配置 |
| --- | --- |
| **华为云码道 CodeArts CLI（首推）** | 在工具详情里点「配置码道凭据」，填入已开通码道服务的华为云账号 AK、SK，保存后选择模型并运行验证即可在手机「工厂助手」中连续对话和做应用。[查看码道 AK/SK 获取步骤](workshop-console.md#码道-aksk-怎么获取) |
| **CodeBuddy CLI** | 使用官方账号时，点「启动官网授权」，打开返回的官方链接或扫码登录；回到管理台刷新状态后运行验证即可。也可以复用统一模型服务。 |
| **Qwen Code / Gemini CLI / DSH 等** | 先在管理台「模型与 API Key」中添加模型服务并扫描模型，再回到对应工具里选择模型并验证。各工具支持范围见[工作室管理台说明](workshop-console.md)。 |

## 6. 扫码连接工作室，授权当前手机

网页与手机配合 · 完成首次配对

1. 在网页向导的「接入手机」步骤点一下刷新接入码，让页面显示最新的二维码。
2. 打开手机上的「快递员」，进入「配置管理 → 工作室」，点「扫描工作室接入码」（或粘贴完整接入码），核对工作室名称、地址和证书指纹后，点「确认接入此工作室」。
3. 在手机上点「打开工作室授权 → 开启手机管理」，向你的工作室发送这部手机的授权申请。
4. 回到电脑网页向导的「接入手机」步骤，在「待授权手机」列表里核对设备信息并点击批准（申请有效期为 10 分钟，过期可在手机上重发）。
5. 回到手机点「检查授权结果」，在批准后 1 小时内点「领取开发连接」，再回「工作室」页面保存并连接，确认状态变为「工作室已连接」且执行端可用。
6. 最后回到网页向导的「应用签名」步骤，勾选「允许登记当前已配对手机用于调试签名」并保存。这样以后制作或安装新应用时，工作室就能自动将这部手机加入调试 Profile 了。

一切就绪！现在打开[手机使用指南](user-guide.md)，先从「发现」页装一个开源作品试试手，或者去「工厂助手」做你的第一个鸿蒙应用吧。
