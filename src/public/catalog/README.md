# Catalog 目录对接与个人项目能力

`catalog` 模块负责读取长庚开物的公开作品目录、管理个人工作室里的收藏项目，并提供公开仓库搜索、源码拉取、静态检查与受控容器构建能力。

## 核心设计

- **收藏与具体安装版本分离**：收藏项目按“仓库地址 + 工程目录”识别，不绑死在某个历史提交（commit）上；上游更新图标或简介后刷新即可同步，也不会因为版本变化产生重复收藏。而每次代码检查、编译和装机则会单独保存当次锁定的源码版本；取消收藏后，历史快照与安装记录依然保留（详见[手机使用指南](../../../docs/user-guide.md)）。
- **作品详情展示**：目录中的 `summary` 提供列表短摘要；详情页的 `descriptor.details` 分为 `features`（功能介绍）和 `technologies`（技术能力）两组卡片，与同一仓库、工程目录和固定提交绑定。如果历史条目尚未生成这两组结构化内容，客户端会按需读取固定版本 README 中的对应章节作为补充。
- **默认 Git 目录源**：新部署的工作室默认直接读取公共 Git 仓库中的 `apps/catalog.json`，无需维护者额外部署目录服务器，同时保留本地缓存与自定义 HTTPS 目录源支持（详见[作品发布与目录收录指南](../../../docs/app-submission.md)）。
- **跨平台公开仓库搜索（`src/discovery.js`）**：供「工厂助手」在对话中检索公开目录及 GitHub、GitCode、Gitee 上的开源鸿蒙仓库，支持按功能/效果摘录筛选并解析固定提交，确认后加入用户的个人收藏。
- **README 与图标缩略处理（`src/presentation.js` / `src/icon-thumbnail.js`）**：按固定提交读取 README 简介、应用图标和预览图引用；对符合边界的 8 位 RGB/RGBA 非交错 PNG 自动生成轻量缩略图并合成分层图标，保证列表翻页流畅。

## 在电脑上独立运行 Catalog CLI

在仓库根目录下使用 Node.js 24 和 npm 安装依赖：

```powershell
npm ci --prefix src/public/catalog --ignore-scripts --workspaces=false
```

新建一份本地 JSON 配置文件（例如 `D:/hespercraft/catalog-client.json`），将 `directory` 改为你电脑上存放状态数据的绝对路径：

```json
{
  "directory": "D:/hespercraft/catalog-state",
  "ownerId": "my-owner",
  "deviceId": "my-device"
}
```

未配置 `centerFile`（本地文件绝对路径）或 `centerUrl`（HTTPS 地址）时，默认使用空目录且不主动联网。可以使用以下命令查询公开目录和个人收藏列表：

```powershell
npm --prefix src/public/catalog start -- --config D:/hespercraft/catalog-client.json catalog.list
npm --prefix src/public/catalog start -- --config D:/hespercraft/catalog-client.json projects.list
```

可通过 `--args` 传入 JSON 参数，支持的操作包括：`catalog.list`、`catalog.get`、`catalog.select`、`projects.add`、`projects.list`、`projects.get`、`projects.remove`、`projects.status`、`projects.inspect`、`projects.build` 和 `catalog.recommend`。

若需使用 `projects.inspect` 检查源码，本机需安装 Git；若需使用 `projects.build` 执行隔离编译，还需在配置中提供 `sandbox` 对象（指定 `docker`、`git` 绝对路径、固定容器镜像摘要 `image` 与工作目录 `workspaceRoot`）。独立 CLI 不负责应用签名与手机安装，完整装机闭环由个人工作室完成。

更多说明请参阅：[作品发布与目录收录指南](../../../docs/app-submission.md) · [外部项目与代码托管同步](../../../docs/external-projects.md) · [项目概览与公开范围](../../../docs/overview.md)。
