"""Windows desktop launcher for the existing Linux installation wizard."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

INSTALLER = "https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/src/public/control-plane/scripts/install.sh"


def ssh_arguments(mode, host, user, port, archive_dir=None):
    if mode not in ("inspect", "install"):
        raise ValueError("请选择检查或安装。")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]{0,252}", host):
        raise ValueError("服务器地址请填写域名或 IPv4 地址。")
    if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", user):
        raise ValueError("请填写有效的 Linux 用户名。")
    if not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
        raise ValueError("SSH 端口应在 1 到 65535 之间。")
    shell = "bash" if mode == "inspect" or user == "root" else "sudo bash"
    command = f"bash -o pipefail -c 'curl -fsSL {INSTALLER} | {shell} -s -- --{mode}'"
    if archive_dir is not None:
        if mode != "install" or not re.fullmatch(r"/tmp/hespercraft-clt\.[A-Za-z0-9]{10}", archive_dir):
            raise ValueError("上传目录无效，请重新选择工具包。")
        command = command[:-1] + f" --interactive --clt {archive_dir}/clt.zip'"
    ssh = Path(os.environ.get("SystemRoot", "C:/Windows")) / "System32/OpenSSH/ssh.exe"
    return [str(ssh), "-T" if mode == "inspect" else "-tt", "-p", port, "--", f"{user}@{host}", command]


def run_remote(mode, host, user, port, archive=None):
    args = ssh_arguments(mode, host, user, port)
    if archive:
        if mode != "install" or not Path(archive).is_file():
            raise ValueError("请重新选择华为 Linux 工具包。")
        print("正在上传工具包；如果弹出 SSH 登录提示，请使用同一个服务器账号。", flush=True)
        setup = subprocess.run([args[0], "-T", *args[2:-1], "mktemp -d /tmp/hespercraft-clt.XXXXXXXXXX"],
                               check=True, stdout=subprocess.PIPE)
        directory = setup.stdout.decode("ascii").strip()
        args = ssh_arguments(mode, host, user, port, directory)
        dest = f"{user}@{host}:{directory}/clt.zip"
        print(f"服务器上的工具包位置为 {directory}/clt.zip", flush=True)
        subprocess.run([str(Path(args[0]).with_name("scp.exe")), "-P", port, "--",
                        str(Path(archive).resolve()), dest], check=True)
    return subprocess.run(args, check=False, stdout=subprocess.PIPE if mode == "inspect" else None)


def main():
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk

    window = tk.Tk()
    window.title("搭建个人工作室")
    panel = ttk.Frame(window, padding=18)
    panel.pack()
    fields = []
    for row, (label, default) in enumerate((("服务器地址", ""), ("SSH 用户名", ""), ("SSH 端口", "22"))):
        ttk.Label(panel, text=label).grid(row=row, column=0, sticky="w", pady=5)
        entry = ttk.Entry(panel, width=35)
        entry.insert(0, default)
        entry.grid(row=row, column=1, sticky="ew")
        fields.append(entry)

    archive = tk.StringVar()
    file_label = tk.StringVar(value="工具包已在服务器上时可以跳过")
    def select_archive():
        chosen = filedialog.askopenfilename(title="选择华为 Linux Command Line Tools 压缩包")
        if chosen:
            archive.set(chosen)
            file_label.set(Path(chosen).name)
    ttk.Button(panel, text="选择电脑上的工具包", command=select_archive).grid(row=3, column=0, pady=5)
    ttk.Label(panel, textvariable=file_label, wraplength=250).grid(row=3, column=1, sticky="w")

    def launch(mode):
        values = [entry.get().strip() for entry in fields]
        try:
            args = ssh_arguments(mode, *values)
            if not Path(args[0]).is_file():
                raise ValueError("请在 Windows 可选功能中安装 OpenSSH 客户端。")
            if mode == "install" and not messagebox.askyesno("安装工作室", "在这台服务器上启动安装向导？安装需要管理员权限。"):
                return
            console = Path(sys.executable).with_name("python.exe")
            extra = [archive.get()] if mode == "install" and archive.get() else []
            subprocess.Popen([str(console), str(Path(__file__).resolve()), mode, *values, *extra],
                             creationflags=subprocess.CREATE_NEW_CONSOLE)
        except (ValueError, OSError) as error:
            messagebox.showerror("无法开始", str(error))

    ttk.Label(panel, text="连接后按 SSH 提示登录；检查结果和安装进度显示在新窗口。").grid(
        row=4, columnspan=2, pady=12)
    ttk.Button(panel, text="检查服务器", command=lambda: launch("inspect")).grid(row=5, column=0)
    ttk.Button(panel, text="安装工作室", command=lambda: launch("install")).grid(row=5, column=1)
    fields[0].focus()
    window.mainloop()


if __name__ == "__main__":
    if len(sys.argv) in (5, 6):
        try:
            inspect = sys.argv[1] == "inspect"
            result = run_remote(*sys.argv[1:])
            if inspect and result.returncode == 0:
                report = json.loads(result.stdout)
                route = report["route"]
                print({"review-existing": "检测到已有工作室或安装记录，请先打开原管理台查看进度。",
                       "check-host": "服务器还有项目需要处理，请查看下方原因。",
                       "plan-install": "检查完成。请核对下方提示，然后回到安装助手点击“安装工作室”。"}[route])
                for item in report.get("notes", []):
                    print("·", item)
            if result.returncode:
                print("操作未完成，请查看上方的 SSH 或安装提示。")
        except (OSError, ValueError, KeyError, subprocess.CalledProcessError):
            print("操作未完成。请核对服务器地址、账号、工具包和上方提示。")
        finally:
            input("按回车关闭此窗口。")
    else:
        main()
