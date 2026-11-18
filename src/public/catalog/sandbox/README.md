# 本地隔离构建镜像配方

此目录提供外部开源项目隔离构建的镜像定义和容器内构建入口。个人工作室可在受限 rootful Podman 容器中，结合过滤后的官方 Linux 工具副本完成无签名 SDK 构建，再交由外部安装流水线完成独立签名与设备交付（见[外部项目指南](../../../../docs/external-projects.md)）。不得上传或公开分发包含华为官方 SDK 的容器镜像。

准备四个**本地**输入：

1. `BASE_IMAGE`：用户选择并核对的 Node.js 24 Linux 镜像完整 `@sha256:` 摘要；不要使用浮动标签。
2. `linux_sdk`：从用户持有的官方 Linux DevEco 命令行工具准备的独立工具副本，须含 `tools/hvigor/bin/hvigorw.js`、`jbr/bin/java` 与 `sdk/default/openharmony`。复制前排除并复核私钥、签名材料、账号和登录态，检查符号链接及依赖完整性；不要直接把未经筛选的安装目录交给镜像构建。不从网络下载或在本仓提交 SDK。
3. `dependency_cache`：用户预先准备的离线依赖缓存目录；没有依赖时仍提供一个空目录。若 hvigor 需要预装的工具，可将经过核对的工具缓存放在 `hvigor-home/`，入口会复制到容器临时 HOME 的 `.hvigor/`。不得放入账号、登录态或签名材料；所需依赖缺失时构建失败，不在容器内联网补装。
4. `system_packages`：仅放经核验且与固定 Debian 基础镜像内 `libc6` 版本相容的 `libc-bin` Debian 包，重命名为 `libc-bin.deb`。Dockerfile 核对包名、架构及安装依赖，提供 `restool` 在 Linux 上通过 `execvp` 调用的 `/usr/bin/locale`。镜像构建保持离线；不在运行容器中安装系统包。

在具备 Docker BuildKit 的**自有隔离节点**执行镜像构建；以下是参数结构，路径和基础镜像摘要由用户填入：

```bash
docker buildx build --load --network=none \
  --build-arg BASE_IMAGE='node:24-bookworm-slim@sha256:<核对后的完整64位摘要>' \
  --build-context linux_sdk='/path/to/user-owned-linux-tools' \
  --build-context dependency_cache='/path/to/offline-cache' \
  --build-context system_packages='/path/to/verified-offline-debian-package' \
  -f src/public/catalog/sandbox/Dockerfile -t harmony-sandbox:local src/public/catalog/sandbox
docker image inspect harmony-sandbox:local --format '{{.Id}}'
```

本地构建通常只有镜像 ID（`sha256:<64位>`），不一定有 `RepoDigests`。Catalog 运行器支持并核验固定本地 ID 或仓库摘要，无需为取得仓库摘要推送含专有 SDK 的镜像。运行器要求 `--network=none`、只读根、普通用户、能力清空和资源限制。容器入口固定为 `/opt/harmony-sandbox/build /source /output`；输入源码只读挂载，输出目录可写，不挂载凭证或签名材料。脚本只从受控工作副本构建并复制 HAP，不执行签名或安装。HAP 文件名不能作为“绝对未签名”的密码学证明，输出仅供后续独立核验。

资源与环境要求：Linux 上的 `restool` 会通过 `execvp` 调用 `/usr/bin/locale`，缺少 `libc-bin` 将导致资源编译失败；同时 HarmonyOS SDK 构建在 512 MiB 内存上限下可能触发 OOM（退出码 255），因此应按隔离构建运行器的 2 GiB 内存上限配置容器资源。此 SDK 镜像配方需在使用者自己的离线环境中实际构建，并以生成的无签名 HAP 文件及包内元数据核验。

官方 SDK 与离线缓存作为 root-owned 私有只读挂载，镜像不对外发布。当前运行器使用受限 rootful Podman worker，并核实非 root UID、只读根与源码挂载、无网络、空 capabilities、`no-new-privileges` 及内存、CPU 和进程数限额；这不构成多用户强隔离安全保证。一次固定仓库构建成功也不保证其他工程在该工作室资源内均能成功构建。
