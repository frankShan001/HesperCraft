# 用户图文说明维护

`user-guide.json` 是使用说明的唯一内容源；手机指南在 `docs/assets/user-guide/` 只引用已核对的操作局部图。手动安装维护在 `docs/workshop-setup.md`，电脑助手流程维护在 `docs/local-ai-setup.md`。

在项目根运行：

```powershell
node src/public/devtools/scripts/guides/build.cjs
node src/public/devtools/scripts/guides/check.cjs
```

生成 `docs/user-guide.md` 与 `local/generated/user-guide/index.html`。后者将截图内嵌，可离线打开和打印。界面检查验证图片加载、桌面/手机布局、步骤链接、打印正文与导航隐藏以及零外网请求，不调用云服务或手机。

更新管理台样例图时，可运行 `node src/public/control-plane/tests/console-browser-acceptance.cjs`，从隔离服务的示例画面裁出相关控件并审阅后更新。截图使用示例数据，不访问生产节点；不得用含真实会话、凭据、接入二维码或设备身份的生产截图替代。旧向导截图工具已经移除，不保留其命令入口。
