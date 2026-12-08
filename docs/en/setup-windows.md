# Windows GUI Installer Guide

<p><strong>English</strong> · <a href="../setup-windows.md">简体中文</a></p>

> [!NOTE]
> **Best for**: Windows desktop users who prefer a graphical launcher rather than typing SSH commands or uploading toolchains via SCP manually.  
> This guide covers **Part 1: Installing the Personal Workshop onto your Linux cloud server and obtaining your Console URL**. Once complete, continue with the unified [6-Step Onboarding & Phone Pairing Guide](workshop-setup.md#2-sign-in-to-the-console-and-run-the-6-step-wizard).
>
> - Prefer running commands directly in a Linux terminal? See [Linux CLI Installation](workshop-setup.md#1-inspect-environment-and-install-the-workshop)
> - Want an AI coding assistant to handle deployment? See [Deploy with an AI Assistant](local-ai-setup.md)

---

## Prerequisites

| Item | Requirement |
| :--- | :--- |
| **Windows PC** | Python 3 with **Tkinter** (`tk`) installed, plus the built-in Windows **OpenSSH Client** (enable under *Settings → System → Optional features* if missing) |
| **Linux Cloud Server** | Fresh `Ubuntu 24.04 x86_64` recommended (existing Linux servers and reverse proxies can also be reused), with at least `2 vCPUs / 2 GB RAM / 20 GB disk` |

---

## Step 1: Open Firewall Ports & Download HarmonyOS Command Line Tools

1. In your cloud provider's security group console, allow inbound ports:
   - **Workshop-managed TLS**: `TCP 80 / 443 / 9100 / 9443` (plus `UDP 500 / 4500` if you plan to install Courier wirelessly via QR code);
   - **Reusing an existing reverse proxy**: `TCP 9100` plus your HTTPS site ports.
2. Download the **Linux Command Line Tools** archive from the [Huawei Developer Download Center](https://developer.huawei.com/consumer/cn/download/) onto your Windows PC, and copy the official **`SHA-256` checksum** shown on the download page.

<p align="center">
  <img src="../assets/workshop-setup/prepare-server.png" width="680" alt="Verify security group ports and download Huawei Linux Command Line Tools before starting"><br>
  <sub>Figure 1: Verify cloud firewall ports and keep the Huawei Linux Command Line Tools archive ready locally</sub>
</p>

---

## Step 2: Launch the GUI Assistant, Enter Server Info & Select the Archive

1. Clone or download this repository, open `src → public → control-plane → scripts`, and double-click **`workshop-launcher.pyw`** ([view launcher source](../../src/public/control-plane/scripts/workshop-launcher.pyw)).
2. Enter your cloud server's **public IP or hostname**, **SSH username** (such as `root`), and **SSH port** (default `22`).
3. Click **Select Toolchain on PC** (`选择电脑上的工具包`) and pick the downloaded Huawei Linux Command Line Tools archive (the launcher uploads it automatically during installation; skip if the archive is already on the server).
4. Click **Check Server** (`检查服务器`) first. Verify the host key fingerprint in the SSH terminal window that pops up, enter your SSH password, and confirm the read-only inspection passes.

<p align="center">
  <img src="../assets/workshop-setup/windows-launcher.png" width="540" alt="Windows GUI Installer showing server fields, toolchain selector, and Check/Install buttons"><br>
  <sub>Figure 2: Windows GUI Installer interface (IP address and filename shown are examples)</sub>
</p>

> [!TIP]
> If Windows asks *"How do you want to open this file?"*, install Python 3 with the **tcl/tk and IDLE** feature checked. If the inspection report shows an existing workshop is already installed on the server, open your existing Console URL and proceed directly to onboarding.

---

## Step 3: Click "Install Workshop" & Copy Your Console URL

1. Once inspection passes, click **Install Workshop** (`安装工作室`) in the launcher window and confirm.
2. A new terminal window uploads the toolchain archive and starts the interactive setup wizard: paste the official **`SHA-256` checksum**, confirm your domain or public IPv4 address, and either reuse your existing reverse proxy or enter a certificate notification email and accept ACME terms for automatic HTTPS.
3. When installation finishes, copy the **Workshop Console URL** printed at the end (initial password: `666666`).

<p align="center">
  <img src="../assets/workshop-setup/interactive-wizard.png" width="680" alt="Terminal output showing the Workshop Console URL and initial password after installation"><br>
  <sub>Figure 3: When installation completes, the terminal outputs your Workshop Console URL and initial password (example IP shown)</sub>
</p>

---

> [!IMPORTANT]
> **Next Step: Initialize the Workshop & Pair Your HarmonyOS Phone**  
> With your Console URL ready, continue directly to **[Sign In to the Console & Run the 6-Step Onboarding Wizard](workshop-setup.md#2-sign-in-to-the-console-and-run-the-6-step-wizard)**.
