# 首次手机接入

个人工作室的管理者可在初始化向导「接入手机」准备安装服务，然后点「生成安装二维码」。新版节点包包含构建所需的快递员源码，使用该工作室的包名、AGC 项目和普通调试签名。当前支持托管 HTTPS 的公网 IPv4，要求可用的 SDK、HDC、systemd、IKEv2 和 UDP 500/4500。二维码兑换一次，有效期一小时。装好后再用快递员扫描工作室接入码。操作步骤见[首次部署与手机接入](../../../../docs/workshop-setup.md#5-构建并首次安装快递员)。

以下说明适用于独立测试部署。本目录属于 control-plane 模块：手机尚未安装 Courier 时，通过系统 IKEv2 VPN 接入云端 HDC。独立 Linux/HDC HOME、单次邀请和专用测试包名使首次接入不依赖原 Courier、Relay 或开发电脑转发。

浏览器入口为 `/first-connect/`。邀请位于 URL fragment，兑换后立即清除；HTTPS HttpOnly Cookie 限定当前接入入口。CA 和 VPN 参数仅向当前会话提供。手机开启无线调试后只输入端口，目标地址从专用 VPN 的实际租约取得，不接受任意 IP。

顶部状态提示滚动时保持可见，长错误可在提示框内滚动。已验证通过手机系统 IKEv2 VPN 与无线调试连接测试节点；参数目前需要在系统设置中填写并保存复用，尚未确认普通网页可调用的系统一键导入入口。参阅[首次部署与手机接入](../../../../docs/workshop-setup.md)。

连接明确授权后，云端取得设备标识，使用节点拥有者的 AGC 配置准备独立身份、构建并验签。最后由用户点击安装，双端核对文件散列及设备实际包名和版本。安装已经开始但结果不确定时，只查询结果，不重复安装。

当前测试固定使用 `com.harmonyfactory.courier.firstconnect`，显示名“快递员·首连验证”；拒绝覆盖 `com.example.courier`。这不是通用的已安装 Courier 迁移/升级工具；已验证的连接不代表全新用户账号、签名和完整装机流程已验收。

## 部署与验证

仅在拥有者明确授权的测试节点运行：

1. 按操作系统软件源安装 `charon-systemd`、`strongswan-swanctl`、`libcharon-extra-plugins`、`libstrongswan-extra-plugins`。确认未占用 UDP 500/4500，云防火墙允许这两个端口。
2. 用 `../scripts/first-connect-vpn.py prepare --server <公网IP>` 配置独立服务；依赖已有可信 HTTPS IP 证书和受控续期，保留 AppArmor，限制 VPN 用户访问范围。
3. 使用 `../scripts/deploy-first-connect.py --help` 查看显式 SSH 部署参数。密码从 stdin 读取，私有 env 中的 AGC 凭据和选定项目仅写节点私有文件，不作为命令行参数。脚本准备专用源码工作区、预构建、独立 HDC 和网页；不操作手机或旧 Relay。
4. 在服务器执行 `python3 /opt/harmony-node/first-connect/server.py issue --hours 12` 生成新的私有邀请。邀请写入 `/var/lib/harmony-first-connect/invitation.json`，不要公开到文档或发布包。
5. 将邀请文件安全保存到本机后，运行 `node src/public/control-plane/first-connect/live-acceptance.cjs <邀请文件>` 做真实 HTTPS 网页验收。该验收消耗邀请且不执行设备操作；之后另发一份用户邀请。
6. `node src/public/control-plane/first-connect/live-acceptance.cjs <用户邀请文件> --qr-only` 生成二维码，不兑换邀请。

`ike-probe.py <公网IP>` 检查公网 IKE 握手，需要 Python cryptography。`linux-vpn-acceptance.py` 在隔离网络命名空间验证真实 EAP、租约和通信，仅 root 在专用测试机执行；不能替代鸿蒙真机验收。

专项检查：`python -m unittest discover -s src/public/control-plane/first-connect/tests -v`、`node src/public/control-plane/first-connect/browser-acceptance.cjs`。构建/签名实现归 `src/public/delivery/harmony_delivery/signing/first_courier.py`，公开 HTTPS 的可选路由扩展由 `public-https.py` 保留，证书续期不丢失入口。
