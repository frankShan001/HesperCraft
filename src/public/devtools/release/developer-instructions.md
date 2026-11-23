# HesperCraft 开发者与 AI 协作约定

本约定适用于基于 HesperCraft 源码定制、开发和部署个人工作室及手机客户端「快递员（Courier）」的开发者与 AI 助手。你在工作室里创作的独立鸿蒙应用由各自工程自行管理版本，不受此版本规则限制。

## 维护本地定制版本

HesperCraft 的原创公开源码采用 Apache-2.0。GitCode 用户 `shansjl` 维护官方版本和官方作品目录。发布独立派生版时，请使用自己的发行名称，并在 README 或发布说明中注明源自 [HesperCraft](https://gitcode.com/shansjl/HesperCraft)，附上所基于的上游版本或提交。

上游官方版本使用三段式版本号（对应 `vX.Y.Z` 发布标签及 `src/public/courier/official-version.json`）。当你基于某个官方版本做本地修改并重新打包交付时，请在三段基础版本号后面追加第 4 段正整数修订号（例如 `2.3.0.1`、`2.3.0.2`）；只有合并并核对了新的上游官方版本后，才更新前三段版本号，且首次基于新官方版本交付时从 `.1` 开始递增。

在项目 Git 根目录下运行以下命令，即可同步更新工程版本号与 `developer-version.json`（其中 `COMMIT` 为当前合并的官方完整提交号，`CODE` 为高于手机当前已安装版本的整数 `versionCode`）：

```sh
python src/public/devtools/scripts/developer-update.py revise COMMIT CODE
```

请将生成的两处版本变更一并提交，并继续使用你自己的应用包名、证书与签名配置。

## 跟随上游官方更新

当上游发布了新的官方版本标签时，请先把你本地需要保留的改动提交到自己的开发分支，再运行以下命令准备合并：

```sh
python src/public/devtools/scripts/developer-update.py prepare 2.3.1
```

该工具会创建一个独立的合并工作区（保留你原来的开发分支不动）。如果遇到代码冲突，请在该独立工作区中逐项核对双方改动、解决冲突并提交合并结果；随后运行上方的 `revise` 命令递增版本号、完成编译与测试，确认无误后再部署到你自己的工作室和手机。请勿使用强制重置（hard reset）、清空工作区或整目录覆盖的方式处理更新。
