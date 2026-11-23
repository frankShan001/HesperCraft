#!/usr/bin/env bash
set -euo pipefail

mode=${1:-}
case "$mode" in
  --inspect|--install) shift ;;
  '') ;;
  *) echo '用法：install.sh [--inspect | --install [向导参数]]' >&2; exit 2 ;;
esac
command -v python3 >/dev/null || { echo '请先在目标 Linux 主机准备 Python 3，再运行环境探测。' >&2; exit 1; }
repo=/root/HesperCraft
scripts=src/public/control-plane/scripts
release_tag=v2.2.7
using_checkout=false
if [[ -f "${BASH_SOURCE[0]:-}" ]]; then
  script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  report=$(python3 -B "$script_dir/inspect-host.py")
  if [[ "$script_dir" == */"$scripts" && -e "${script_dir%/"$scripts"}/.git" ]]; then
    repo=${script_dir%/"$scripts"}
    using_checkout=true
  fi
else
  report=$(curl -fsSL "https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/$scripts/inspect-host.py?ref=$release_tag" | python3 -B -)
fi
if [[ "$mode" != --install ]]; then printf '%s\n' "$report"; fi
[[ "$mode" != --inspect ]] || exit 0
if [[ -z "$mode" ]]; then
  if ! ( : </dev/tty ) 2>/dev/null; then exit 0; fi
  read -r -p '已完成环境检查，继续准备安装？[y/N] ' answer </dev/tty
  [[ "$answer" == [yY] ]] || exit 0
fi
if [[ $EUID != 0 ]]; then echo '检查完成。安装服务时请使用 root 运行 --install。' >&2; exit 1; fi
python3 -c '
import json, sys
host = json.load(sys.stdin)
if host["route"] == "review-existing":
    sys.exit("检测到已有工作室。请先检查服务；仅中断安装可使用原清单和 setup-node.py --execute 续跑。")
if not host["systemd"] or not host["systemPythonReady"]:
    sys.exit("请确认实际宿主机的 systemd 和 /usr/bin/python3（3.10+），再开始安装。")
if host["architecture"] not in ("x86_64","amd64","aarch64","arm64"):
    sys.exit("当前源码入口没有此架构的运行材料。")
if host["listeningPorts"] is None:
    sys.exit("当前环境无法读取 TCP 监听端口，请在实际宿主机运行。")
if set(host["listeningPorts"]).intersection((8765,8766,7101,9100)):
    sys.exit("工作室内部端口或 Relay 端口已被占用，请先确认服务归属。")
' <<<"$report"

if [[ -e "$repo/.git" && ! -f "$repo/$scripts/inspect-host.py" ]]; then
  echo "已有检出 $repo 使用旧安装器，请先核对本地改动并选用含环境探测的项目版本。" >&2
  exit 1
fi
missing=()
command -v git >/dev/null || missing+=(git)
command -v skopeo >/dev/null || missing+=(skopeo)
python3 -m pip --version >/dev/null 2>&1 || missing+=(python3-pip)
if (( ${#missing[@]} )); then
  if command -v apt-get >/dev/null; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}"
  elif command -v dnf >/dev/null; then
    dnf install -y "${missing[@]}"
  elif command -v yum >/dev/null; then
    yum install -y "${missing[@]}"
  else
    echo "请使用本机软件源补齐：${missing[*]}" >&2; exit 1
  fi
fi
if [[ ! -e "$repo/.git" ]]; then
  git clone --depth 1 --branch "$release_tag" https://gitcode.com/shansjl/HesperCraft.git "$repo"
elif [[ "$using_checkout" == false ]]; then
  if ! expected=$(git -C "$repo" rev-parse --verify "refs/tags/$release_tag^{commit}") ||
     [[ "$(git -C "$repo" rev-parse HEAD)" != "$expected" ]] ||
     [[ -n "$(git -C "$repo" status --porcelain)" ]]; then
    echo "已有源码目录与 $release_tag 的干净检出不一致。请核对本地修改，或在自己的检出中运行安装脚本。" >&2
    exit 1
  fi
fi
if ( : </dev/tty ) 2>/dev/null; then
  exec python3 -B "$repo/$scripts/setup-from-git.py" "$@" </dev/tty
fi
exec python3 -B "$repo/$scripts/setup-from-git.py" "$@"
