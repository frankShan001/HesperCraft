# First-Time Deployment & Phone Pairing

<p><strong>English</strong> · <a href="../workshop-setup.md">简体中文</a></p>

> [!NOTE]
> **Jump to Your Current Stage**
> - **No cloud workshop yet** → Start with [Prerequisites](#prerequisites) and [Step 1](#1-inspect-environment-and-install-the-workshop) below
> - **Already have your Workshop Console URL** → Jump to [Step 2: Sign In to the Console & Run the 6-Step Wizard](#2-sign-in-to-the-console-and-run-the-6-step-wizard)
> - **Phone already paired with your workshop** → Go straight to the [Mobile User Guide](user-guide.md)

### End-to-End Roadmap

| Step | Task | Where | Completion Indicator |
| :---: | :--- | :--- | :--- |
| **1** | [Inspect Environment & Install Workshop](#1-inspect-environment-and-install-the-workshop) | Linux server terminal | Installer prints your Console URL |
| **2** | [Sign In & Run 6-Step Wizard](#2-sign-in-to-the-console-and-run-the-6-step-wizard) | Desktop browser | Password updated; shows `准备个人工作室 · 已配置` (Configured) |
| **3** | [Configure Huawei Developer Account](#3-configure-your-huawei-developer-account) | Desktop browser | Shows `项目访问已验证` (Project Access Verified) |
| **4** | [Connect AI](#4-connect-ai) | Desktop browser | Shows `调用测试通过` (Test Passed) and set as default |
| **5** | [Build & First-Install Courier](#5-build-and-first-install-courier) | Browser + Phone | **Courier** (`快递员`) appears on your phone home screen |
| **6** | [Pair & Authorize Your Phone](#6-scan-to-pair-with-workshop-and-approve-your-phone) | Phone + Browser | Courier displays `工作室已连接` (Workshop Connected) |

---

## Prerequisites

Your **Personal Workshop** runs on your Linux cloud server to fetch source code, compile, and sign packages; **Courier** (`快递员`) runs on your HarmonyOS phone so you can submit ideas, track progress, and install apps. Have these four items ready:

| Item | Requirement | Purpose |
| :--- | :--- | :--- |
| **Linux Cloud Server** | Fresh `Ubuntu 24.04 x86_64` recommended; reserve **2 vCPUs / 2 GB RAM / 20 GB disk** with `root`/`sudo` access | Hosts your Personal Workshop |
| **Huawei Developer Account** | Identity-verified Huawei Developer account | AppGallery Connect (AGC) app registration & debug signing |
| **AI Service Account** | Huawei Cloud **CodeArts** (`华为云码道`) account or compatible AI CLI / model API key | Powers **Factory Assistant** (`工厂助手`) to write & fix code |
| **HarmonyOS Phone** | `HarmonyOS 6.1.1` or later recommended | Runs **Courier** and your installed apps |

---

## 1. Inspect Environment and Install the Workshop

<a name="materials"></a>

> **`Where to run`**　Your Linux cloud server (via SSH from macOS/Linux/Windows or your cloud provider's web terminal).

> [!NOTE]
> **Choose Your Installation Method** (if your Workshop Console is already reachable, skip to [Step 2](#2-sign-in-to-the-console-and-run-the-6-step-wizard)):
> - **Fresh server or reusing an existing HTTPS reverse proxy (CLI recommended)** → Follow *"Launch the Interactive Installer on Linux"* below.
> - **Windows user preferring a GUI** → See the [Windows GUI Installer Guide](setup-windows.md) (or expand [Windows GUI Launcher](#windows-launcher) below).
> - **Prefer an AI coding assistant** → Read [Deploy with an AI Assistant](local-ai-setup.md).
> - **Air-gapped / intranet server** → Read [Linux Low-Level & Offline Reference](linux-operations.md).

### Launch the Interactive Installer on Linux

1. **Open firewall ports & upload Huawei Command Line Tools**: Allow the required security group ports, download the **Linux Command Line Tools** archive from the [Huawei Developer Download Center](https://developer.huawei.com/consumer/cn/download/), note its official **`SHA-256` checksum**, and upload the archive to your cloud server.

<p align="center">
  <img src="../assets/workshop-setup/prepare-server.png" width="680" alt="Verify firewall ports and prepare Huawei Linux Command Line Tools"><br>
  <sub>Figure 1-1: Confirm cloud firewall ports and upload the Huawei Linux Command Line Tools archive</sub>
</p>

2. **Run the installer in your server terminal** (omit `sudo` if already logged in as `root`):

   From a GitHub checkout (recommended anywhere with fast GitHub access):
   ```sh
   git clone --depth 1 --branch v2.2.7 https://github.com/frankShan001/HesperCraft.git /root/HesperCraft
   sudo bash /root/HesperCraft/src/public/control-plane/scripts/install.sh
   ```
   Or via one-line `curl` from the official GitCode release tag:
   ```sh
   curl -fsSL https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/src/public/control-plane/scripts/install.sh?ref=v2.2.7 | sudo bash
   ```

3. **Follow the interactive prompts**: The script runs a read-only host check first (if it reports `review-existing`, inspect your existing installation before proceeding). On a clean host, enter `y` to continue, provide your domain or static public IPv4 address, enter the Command Line Tools archive path and `SHA-256` checksum, and choose either **reusing an existing HTTPS reverse proxy** or **automatic certificate management** (entering an ACME notification email and accepting terms).
4. **Save your Console URL**: Once installation completes, copy the **Workshop Console URL** printed in the terminal (if reusing Nginx/reverse proxy, include the generated config snippets and reload your proxy as instructed). Continue to [Step 2](#2-sign-in-to-the-console-and-run-the-6-step-wizard).

<p align="center">
  <img src="../assets/workshop-setup/interactive-wizard.png" width="680" alt="Interactive wizard printing the Workshop Console URL and initial password"><br>
  <sub>Figure 1-2: Upon completion, the wizard outputs your Workshop Console URL and initial password (example IP shown)</sub>
</p>

<a name="windows-launcher"></a>

<details>
<summary><strong>🪟 Using the Windows GUI Installer</strong></summary>

<br>

The Windows launcher connects over SSH, uploads the toolchain archive if needed, and starts the exact same server installer:

1. Download or clone this repository, navigate to `src/public/control-plane/scripts/`, and double-click **`workshop-launcher.pyw`** ([source](../../src/public/control-plane/scripts/workshop-launcher.pyw)). Install Python 3 with Tk and the Windows OpenSSH Client if prompted.
2. Enter your server's public IP/hostname, SSH user, and port (default `22`), then click **Check Server** (`检查服务器`).
3. Click **Select Toolchain on PC** (`选择电脑上的工具包`) and pick your Huawei **Linux Command Line Tools** archive (skip if already uploaded).
4. Click **Install Workshop** (`安装工作室`) and follow the terminal prompts for the `SHA-256` checksum and HTTPS mode. See the full [Windows GUI Installer Guide](setup-windows.md).

</details>

<details>
<summary><strong>🔌 Reference: Network Ports, Reverse Proxy & OS Requirements</strong></summary>

<br>

| Deployment Mode | Required Inbound Ports |
| :--- | :--- |
| **Workshop-managed TLS** | `TCP 80` (ACME HTTP-01 issuance/renewal), `TCP 443` (phone HTTPS), `TCP 9100` (Relay tunnel), `TCP 9443` (admin-only Workshop Console) |
| **Reusing an existing HTTPS proxy** | Mobile HTTPS origin and separate admin HTTPS origin (can use a dedicated port on the same domain); `TCP 9100` on the mobile hostname must reach the workshop directly or via L4 passthrough |
| **Wireless QR first-install (optional)** | Also allow `UDP 500` and `UDP 4500` (IKEv2 VPN for initial wireless debugging) |

- **Loopback-only internal ports**: `7101`, `8765`, and `8766` bind strictly to `127.0.0.1` — **never expose them publicly**.
- **OS & Architecture**: Requires `systemd` and system `Python 3.10+`. `Ubuntu 24.04 x86_64` is fully verified; `ARM64` requires matching ARM64 Node/JDK/OCI runtime artifacts and compatible Huawei build tools (the bundled CodeArts native binary targets `Linux x86_64`). See [Control Plane Docs](../../src/public/control-plane/README.md).

</details>

<details>
<summary><strong>❓ Troubleshooting: Service Failed to Start or Console Unreachable</strong></summary>

<br>

Before exiting, the installer verifies `harmony-control`, `hm-tunnel`, and `harmony-foreman` are active. If installation halts or your browser cannot reach the console:

1. **Check systemd service states**:
   ```sh
   sudo systemctl status harmony-control hm-tunnel harmony-foreman nginx --no-pager
   ```
   Inspect recent logs for any `failed` or `inactive` service:
   ```sh
   sudo journalctl -u harmony-control -n 50 --no-pager
   ```
   After fixing the root cause, re-run the installer (or resume with `/root/harmony-install/output/setup-manifest.json`).
2. **Test local loopback**:
   ```sh
   curl -I -H 'Host: <YOUR_PUBLIC_IP_OR_DOMAIN>:9443' http://127.0.0.1:8765/console/
   ```
   - `200` or `302` → Services are healthy; check your **cloud security group, host firewall (`ufw`), or reverse proxy**.
   - Connection refused → Check listening sockets with `sudo ss -lntup | grep -E '8765|8766|9100|9443|443'`.
3. **Verify firewall & proxy reload**:
   - **Workshop-managed TLS**: Confirm `TCP 9443`, `443`, `9100`, and `80` are open in both your cloud firewall and `sudo ufw status`.
   - **Existing Nginx**: Confirm generated site snippets are included and run `sudo nginx -t && sudo systemctl reload nginx`.

</details>

---

## 2. Sign In to the Console and Run the 6-Step Wizard

> **`Where to run`**　Desktop Browser → Workshop Console

### 2.1 Sign In with Initial Password
Open your Workshop Console URL, enter the initial admin password `666666`, and click **Sign In** (`登录`).

<p align="center">
  <img src="../assets/user-guide/workshop-login.jpg" width="420" alt="Initial Workshop Console login screen"><br>
  <sub>Figure 2-1: Sign in for the first time using initial password <code>666666</code></sub>
</p>

### 2.2 Set Your Own Admin Password
Choose a strong password (`8–128` characters) and click **Save Password & Start Onboarding** (`保存密码并开始初始化`). The initial password is invalidated immediately.

<p align="center">
  <img src="../assets/workshop-setup/first-password.png" width="420" alt="Setting a custom admin password on first login"><br>
  <sub>Figure 2-2: Set your admin password to enter the onboarding wizard</sub>
</p>

### 2.3 Verify Workshop Health
The console enters the **6-step onboarding wizard**. As you complete each step, **Next** (`下一步`) unlocks; you can revisit unlocked steps anytime (and **Test Notifications** can be skipped).

Confirm the first step shows `准备个人工作室 · 已配置` (*Prepare Personal Workshop · Configured*), then click **Next · App Signing** (`下一步 · 应用签名`).

<p align="center">
  <img src="../assets/node-console/onboarding-steps.png" width="680" alt="Step 1 of the onboarding wizard showing relay, foreman, and build tools ready"><br>
  <sub>Figure 2-3: Wizard Step 1 — verify all services and build toolchains are online</sub>
</p>

---

## 3. Configure Your Huawei Developer Account

> **`Where to run`**　Desktop Browser → `Onboarding Wizard → App Signing (应用签名)`

1. **Prepare your account**: Register and complete identity verification on [Huawei Developer](https://developer.huawei.com/consumer/en/) ([CN portal](https://developer.huawei.com/consumer/cn/)). All apps built and signed by your workshop belong to your own developer account.
2. **Create an AGC API Client Credential**:
   - Sign in to **AppGallery Connect (HarmonyOS Developer Center)**, navigate to **`Developer Management (开发者管理)`** → **`IDs, Certificates & Profiles → Credentials (凭据)`** → **`Developer-level Credentials (开发者级凭据)`**;
   - Scroll down to the **`API Client Credentials (API 客户端凭据)`** section (not *Service Account Credentials* above it) and click **`Create (创建)`**;
   - Name the credential and select a role with permissions to manage apps, certificates, devices, and debug profiles (e.g., `Administrator` / `管理员`). Copy the generated **`Client ID` (`凭据 ID`)** and **`Key / Secret` (`密钥`)** ([official guide](https://developer.huawei.com/consumer/cn/doc/AppGallery-connect-Guides/agcapi-getstarted-0000001111845114#section1679462873111)).
3. **Save credentials & verify project access**:
   - Back in the wizard's **App Signing** (`应用签名`) step, paste `Client ID` and `Client Secret`, then click **Save API Client Credentials** (`保存 API Client 凭据`);
   - Click **Check Project Access** (`检查项目访问`);
   - If the status shows `待选择项目` (*Project Selection Required*), select your AGC project, click **Save Selected Project** (`保存所选项目`), and check again until it displays **`项目访问已验证`** (*Project Access Verified*).

<p align="center">
  <img src="../assets/workshop-setup/agc-signing.png" width="680" alt="App Signing step where AGC Connect API Client ID and Secret are entered"><br>
  <sub>Figure 3-1: Enter your AGC API Client credentials and verify project access</sub>
</p>

> [!TIP]
> - These credentials are used **solely to provision HarmonyOS debug signing materials** and are separate from your AI account in Step 4.
> - Leave *"Allow registering currently paired phones for debug signing"* (`允许登记当前已配对手机`) unchecked for now — you will enable it right after pairing your phone in Step 6.

---

<a name="4-connect-ai"></a>

## 4. Connect AI

> **`Where to run`**　Desktop Browser → `Onboarding Wizard → Connect AI (连接 AI)`

For a quick start, you can configure **Huawei Cloud CodeArts (`华为云码道`)** or expand **Choose Another AI Tool** (`选择其他 AI 工具`) to use **Gemini CLI, Qwen Code, or CodeBuddy Code** with your own API key / account.

### 4.1 Install the Managed CLI
Check the status under your chosen tool (e.g., *Huawei Cloud CodeArts*):
- **`已安装` (Installed)** → Proceed to Step 4.2;
- **`未安装` (Not Installed)** → Click **View Installable Version** (`查看可安装的码道版本`), review the pinned digest, and click **Install This Version** (`安装这个版本`).

<p align="center">
  <img src="../assets/workshop-setup/ai-install.png" width="680" alt="Inspecting and installing the managed CodeArts CLI release"><br>
  <sub>Figure 4-1: Review and install the managed AI CLI binary</sub>
</p>

### 4.2 Connect Account or Model API Key
- **Using Huawei Cloud CodeArts official account**: In Huawei Cloud Console, open **`My Credentials → Access Keys`** (`我的凭证 → 访问密钥`), download your `credentials.csv` ([details](workshop-console.md#how-to-obtain-codearts-aksk)), click **Import from Huawei Cloud Key File** (`从华为云密钥文件填写`) or paste `AK` / `SK`, and click **Save CodeArts Config** (`保存码道配置`).
- **Using third-party API Keys or other CLIs (Gemini CLI / Qwen Code / CodeBuddy)**: Expand **Use Third-Party Model Service** (`使用第三方模型服务`) or **Choose Another AI Tool** (`选择其他 AI 工具`), enter your HTTPS Base URL and API Key, scan or add models, and save. See [Unified Model Services](workshop-console.md#33-configuring-and-reusing-model-services).

<p align="center">
  <img src="../assets/workshop-setup/ai-tools.png" width="680" alt="Configuring CodeArts AK and SK credentials"><br>
  <sub>Figure 4-2: Import CSV or paste credentials and save</sub>
</p>

### 4.3 Verify a Model & Set as Default
1. Under **Available Models** (`可用模型`), select a model and click **Verify Model** (`验证模型`).
2. Once **`调用测试通过`** (*Invocation Test Passed*) appears, click **Set as Default for New Sessions** (`设为新会话默认`).
3. Click **Next · Connect Phone** (`下一步 · 接入手机`) when unlocked.

> [!WARNING]
> Clicking **Verify Model** sends a minimal live test prompt to confirm end-to-end connectivity and may consume a tiny amount of model quota.

<p align="center">
  <img src="../assets/workshop-setup/ai-model.png" width="680" alt="Verifying an AI model and setting it as default for new conversations"><br>
  <sub>Figure 4-3: Verify model connectivity and set it as the default for new conversations</sub>
</p>

---

## 5. Build and First-Install Courier

> **`Where to run`**　Desktop Browser (`Onboarding Wizard → Connect Phone / 接入手机`) + HarmonyOS Phone

If **Courier** (`快递员`) is already installed on your phone, skip to [Step 6](#6-scan-to-pair-with-workshop-and-approve-your-phone).

<details>
<summary><strong>📱 Prerequisite: Enable Developer Options on Your HarmonyOS Phone</strong></summary>

<br>

Both wireless QR installation and USB installation require **Developer Options** in the phone's Main Space (exit Minor Mode / Digital Balance restrictions first):

1. Open **`Settings → About Phone`** (`设置 → 关于本机`).
2. Tap **`Software Version`** (`软件版本` / `HarmonyOS 版本`) **7 times** consecutively and enter your lock-screen PIN to confirm enabling Developer Mode.
3. **HarmonyOS 5 / 6+ prompts a reboot**; after restarting, open **`Settings → System → Developer Options`** (`设置 → 系统 → 开发者选项`) to access **`Wireless Debugging`** (`无线调试`) and **`USB Debugging`** (`USB 调试`).

</details>

### Option A: Wireless QR-Code Install (Recommended)

> [!IMPORTANT]
> **Requirements**: A public IPv4 node where the workshop manages its own TLS certificates, with inbound `UDP 500` and `UDP 4500` open in your cloud firewall.  
> If the wizard indicates your network topology does not support IKEv2 first-connect, expand [Option B: Install via PC & USB Cable](#install-via-pc-and-usb) below.

1. **Generate the one-time installation QR code**: Under **`Connect Phone → First-Time Courier Install`** (`接入手机 → 首次安装快递员`), click **Prepare Phone Install Service** (`准备手机安装服务`) to warm up the build, then click **Generate Install QR Code** (`生成安装二维码`, valid for **1 hour**, single-use). Scan it with your phone's browser over Wi-Fi.

<p align="center">
  <img src="../assets/workshop-setup/generate-install-invitation.png" width="680" alt="Generating a one-time Courier installation QR code"><br>
  <sub>Figure 5-1: Generate a single-use installation QR code</sub>
</p>

2. **Install CA certificate & connect IKEv2 VPN**: On the mobile first-connect page, tap **Download CA Certificate** (`下载 CA 证书`) and install it via HarmonyOS *Settings → Security/Certificates*. Then open *Settings → VPN*, add an `IKEv2` VPN using the server, IPSec identifier, username, password, and CA certificate shown on the page, connect, and switch back to the browser.
3. **Connect Wireless Debugging**: Enable **`Developer Options → Wireless Debugging`** (`无线调试`), enter the displayed **port number** into the mobile webpage, tap **Connect Phone** (`连接手机`), and tap *Allow* on the phone prompt.

<p align="center">
  <img src="../assets/workshop-setup/first-connect-debug.png" width="520" alt="Entering the wireless debugging port on the first-connect webpage"><br>
  <sub>Figure 5-2: Enter the wireless debugging port and tap Connect Phone</sub>
</p>

4. **Install Courier**: Keep VPN and Wireless Debugging active, tap **Install Courier** (`安装快递员`) once it lights up, and wait for **`安装成功`** (*Installation Succeeded*). Open **Courier** from your home screen and proceed to [Step 6](#6-scan-to-pair-with-workshop-and-approve-your-phone).

<p align="center">
  <img src="../assets/workshop-setup/first-connect-install.png" width="520" alt="Tapping Install Courier once signing and compilation finish"><br>
  <sub>Figure 5-3: Tap Install Courier once build and signing are ready</sub>
</p>

<a name="install-via-pc-and-usb"></a>

<details>
<summary><strong>💻 Option B: First-Time Install via Desktop DevEco Studio & USB Cable</strong></summary>

<br>

1. **Open the project**: Install [DevEco Studio](https://developer.huawei.com/consumer/cn/deveco-studio/) and clone this repository. Copy `src/public/courier/build-profile.example.json5` to `src/public/courier/build-profile.json5`, then open `src/public/courier` in DevEco Studio.
2. **Connect your phone**: Enable `Developer Options → USB Debugging`, connect via USB, and authorize debugging on your phone.
3. **Configure signing**: Update `bundleName` in `AppScope/app.json5` to a bundle name under your Huawei Developer account, then open `File → Project Structure → Project → Signing Configs` and complete [automatic signing](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-signing-auto) (or select an existing debug certificate & profile containing your device).
4. **Run & preserve keys**: Select your phone in the toolbar and click **`Run`**. Keep the generated signing files safe so future Courier updates keep the same signing identity.

</details>

---

## 6. Scan to Pair with Workshop and Approve Your Phone

> **`Where to run`**　Courier on Phone + Desktop Browser (`Onboarding Wizard → Connect Phone / 接入手机`)

> [!IMPORTANT]
> **Two Distinct QR Codes**
> - **Step 5 Install QR Code**: Only installs the Courier app onto your phone.
> - **Step 6 Workshop Pairing QR Code**: Pairs your installed Courier client with your Personal Workshop.

### 6.1 Scan the Workshop Pairing QR Code
1. In the browser wizard's **Connect Phone** (`接入手机`) step, click **Refresh Pairing Code** (`刷新接入码`).
2. Open **Courier** on your phone, navigate to **`Settings (配置管理) → Workshop (工作室)`**, tap **Scan Workshop Pairing Code** (`扫描工作室接入码`) (or paste the pairing string), verify the workshop name, endpoint, and TLS fingerprint, and tap **Confirm Workshop** (`确认接入此工作室`).

<p align="center">
  <img src="../assets/workshop-setup/phone-connect.png" width="640" alt="Workshop pairing code panel in the console (sample QR masked)"><br>
  <sub>Figure 6-1: Generate a live pairing QR code in your Workshop Console (sample QR masked)</sub>
</p>

### 6.2 Approve Your Phone in the Console
1. On your phone, tap **`Open Workshop Authorization → Enable Phone Management`** (`打开工作室授权 → 开启手机管理`) to submit a pairing request.
2. In your desktop browser under **`Connect Phone → Phone Requests & Authorizations`** (`手机申请与授权`), verify your device name and key fingerprint, then click **Approve Management & Dev Connection** (`批准管理与开发连接`).

> [!WARNING]
> Pending authorization requests expire after **~10 minutes**; if expired, simply request again from your phone.

<p align="center">
  <img src="../assets/workshop-setup/phone-approval.png" width="640" alt="Approving a pending phone pairing request in the console"><br>
  <sub>Figure 6-2: Verify device fingerprint and approve management & dev connection</sub>
</p>

### 6.3 Claim Connection & Enable Automatic Device Registration
1. Back on your phone, tap **Check Authorization Result** (`检查授权结果`), and within **1 hour** tap **Claim Dev Connection** (`领取开发连接`).
2. Return to the **Workshop** (`工作室`) page, save and connect, and confirm the status reads **`工作室已连接`** (*Workshop Connected*).
3. Finally, revisit the browser wizard's **App Signing** (`应用签名`) step, check **`允许登记当前已配对手机用于调试签名`** (*Allow registering currently paired phones for debug signing*), and save — your workshop can now automatically include this phone in debug profiles whenever you build or install new apps.

---

> [!TIP]
> **🎉 Finishing Up: Optional Push Notifications & Your First App**  
> After pairing, you can set up [offline Push notifications](workshop-console.md#6-configuring-offline-push-notifications-optional) or click **Skip Notifications & Continue** (`跳过通知，继续`). In the final *Build Your First App* step, create and install a quick app in **Factory Assistant** — once the console records your first successful installation, **Enter Overview** (`进入总览`) unlocks!
>
> You're all set! Open the [Mobile User Guide](user-guide.md) to install an open-source app from **Discover** or build your first HarmonyOS app with AI.
