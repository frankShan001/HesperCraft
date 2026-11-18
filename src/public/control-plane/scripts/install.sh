#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 root 身份运行此安装脚本（例如先执行 sudo -i）。" >&2
  exit 1
fi

echo "[1/2] 正在准备基础依赖（git / python3-pip / skopeo）..."
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git ca-certificates python3-pip skopeo

REPO_DIR="/root/HesperCraft"
if [ ! -d "$REPO_DIR/.git" ]; then
  echo "[2/2] 正在克隆长庚开物仓库到 $REPO_DIR ..."
  git clone --depth 1 https://gitcode.com/shansjl/HesperCraft.git "$REPO_DIR"
else
  echo "[2/2] 检测到已有仓库 $REPO_DIR，直接启动部署向导..."
fi

exec python3 "$REPO_DIR/src/public/control-plane/scripts/setup-from-git.py" </dev/tty
