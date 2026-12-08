# Windows 图形安装助手部署指南

<p><strong>简体中文</strong> · <a href="en/setup-windows.md">English</a></p>

> [!NOTE]
> **适用场景**：习惯图形界面的 Windows 用户，不想手动敲 SSH 命令或用 SCP 上传编译工具包。  
> 本文只负责**第一步：把工作室安装到你的 Linux 云服务器并拿到管理台地址**；安装完成后，统一进入 [初始化与手机接入指南](workshop-setup.md#2-登录管理台与六步向导)。
>
> - 更习惯直接在 Linux 终端敲命令？请看 [Linux 命令行安装](workshop-setup.md#1-检查环境并安装工作室)
> - 想直接让 AI 助手代劳？请看 [用 AI 助手部署](local-ai-setup.md)

---

## 开始前准备

| 准备项 | 具体要求 |
| :--- | :--- |
| **Windows 电脑** | 已安装带 Tk 组件的 Python 3，以及 Windows 自带 OpenSSH 客户端（可在「系统 → 可选功能」开启） |
| **Linux 云服务器** | 推荐全新 `Ubuntu 24.04 x86_64`（也可复用已有 Linux 服务器与反代），至少 `2 核 CPU / 2 GB 内存 / 20 GB 磁盘` |

---

## 第 1 步：放行安全组端口并下载华为编译工具包

1. 在云厂商控制台放行安全组入站端口（工作室自动管证书时放行 `TCP 80 / 443 / 9100 / 9443`，扫码首装额外放行 `UDP 500 / 4500`；复用已有反代则放行 `TCP 9100` 与对应站点端口）。
2. 前往 [华为开发者联盟下载中心](https://developer.huawei.com/consumer/cn/download/) 下载 **Linux Command Line Tools** 压缩包到 Windows 电脑本地，并记下下载页的 **`SHA-256` 校验值**。

<p align="center">
  <img src="assets/workshop-setup/prepare-server.png" width="680" alt="安装前确认安全组端口与华为 Linux 编译工具包"><br>
  <sub>图 1：安装前先核对安全组端口，并在本地备好华为 Linux 编译工具包</sub>
</p>

---

## 第 2 步：打开图形助手，填入服务器并选择工具包

1. 下载本项目源码并解压，进入目录 `src → public → control-plane → scripts`，双击运行 **`workshop-launcher.pyw`**（[查看助手源码](../src/public/control-plane/scripts/workshop-launcher.pyw)）。
2. 在窗口中填入云服务器的**公网地址**、**SSH 用户名**（如 `root`）和 **SSH 端口**（默认 `22`）。
3. 点击 **`「选择电脑上的工具包」`**，选中刚才下载的华为 Linux Command Line Tools 压缩包（安装时助手会自动上传；若工具包已在服务器上可跳过）。
4. 先点击 **`「检查服务器」`**，在弹出的 SSH 窗口中核对首次连接指纹并输入密码登录，确认检查通过。

<p align="center">
  <img src="assets/workshop-setup/windows-launcher.png" width="540" alt="Windows 图形安装助手主界面：填写服务器地址、选择工具包并点击检查或安装"><br>
  <sub>图 2：Windows 图形安装助手界面（图中 IP 与文件名为示例）</sub>
</p>

> [!TIP]
> 如果 Windows 提示“选择打开方式”，请先安装带 Tk 的 Python 3；如果检查报告提示服务器上已装过工作室，直接打开原管理台地址进入下一步即可。

---

## 第 3 步：点击「安装工作室」并记下管理台地址

1. 检查通过后，回到助手窗口点击 **`「安装工作室」`** 并确认提示。
2. 新弹出的终端窗口会自动上传工具包并启动交互向导：按提示粘贴官网 **`SHA-256` 校验值**、确认域名或公网 IPv4（已有反代选复用，工作室自动管证书则填通知邮箱并同意条款）。
3. 等待安装完成，复制窗口最后给出的**管理台访问地址**（初始密码 `666666`）。

<p align="center">
  <img src="assets/workshop-setup/interactive-wizard.png" width="680" alt="安装完成后终端显示管理台访问地址与初始密码"><br>
  <sub>图 3：安装完成后，窗口直接输出管理台访问地址与初始密码（图中 IP 为示例地址）</sub>
</p>

---

> [!IMPORTANT]
> **下一步：初始化工作室并安装鸿蒙手机客户端**  
> 拿到管理台地址后，直接继续阅读统一的 👉 **[登录管理台、完成六步初始化与手机接入指南](workshop-setup.md#2-登录管理台与六步向导)**。
