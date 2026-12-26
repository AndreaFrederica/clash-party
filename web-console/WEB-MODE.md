# 完整 Web UI 模式（Electron renderer + authenticated IPC bridge）

`web-console/server.mjs` 是轻量的独立管理台；本文件介绍另一种模式：让现有的
**完整 Clash Party React UI** 在浏览器中运行。

## 工作方式

```text
Browser
  → HTTPS reverse proxy / Caddy
  → 127.0.0.1:8790  主进程 Web 模式服务器
      ├─ 静态 out/renderer 前端（已构建的完整 UI）
      ├─ /web-shim.js：浏览器版 window.electron / ipcRenderer
      └─ /ws：需要登录 Cookie + ORIGIN + CSRF token 的 IPC WebSocket RPC
  → Electron 主进程（Linux 上可用 xvfb-run 无头运行）
      ├─ 原来的 ipcMain handlers / 所有业务模块
      ├─ Mihomo + 本 fork 的 Unbound / listeners / DNS 等能力
      └─ 原生 preload 把事件转发给 WebSocket 客户端
```

这样不需要重写每个页面：**页面仍然是同一套 React 代码，调用仍然走原来的
`ipcMain` handlers**，只是传输从 Electron IPC 换成鉴权后的 HTTP/WebSocket。

## 启用

```bash
export CLASH_PARTY_WEB_MODE=1
export PARTY_WEB_HOST=127.0.0.1
export PARTY_WEB_PORT=8790
export PARTY_WEB_ADMIN_USERNAME=admin
export PARTY_WEB_ADMIN_PASSWORD='至少12位的随机强密码'

# 在仓库目录（已 pnpm install 且 electron-vite build）
node_modules/electron/dist/electron .
```

Windows 上必须使用已构建的 `out/main`、`out/preload`、`out/renderer`，并先在
shell 中删除 `ELECTRON_RUN_AS_NODE`（若存在）。

Linux 服务器通常没有 X display，可用 Xvfb：

```bash
sudo apt-get install -y xvfb
xvfb-run -a --server-args='-screen 0 1440x1000x24' \
  /opt/clash-party/node_modules/electron/dist/electron /opt/clash-party \
  --no-sandbox
```

打包后的 AppImage/deb 可换成对应的可执行文件路径；Electron 仍然会运行主进程和
一个隐藏/虚拟显示上的原生窗口，浏览器是用户访问界面的入口。不要使用
`--no-sandbox` 除非容器内确实需要，优先使用普通非 root 用户并设置
`chrome-sandbox` 权限或容器沙箱策略。

## systemd 示例

```ini
[Unit]
Description=Clash Party full Web UI
After=network-online.target
Wants=network-online.target

[Service]
User=clashweb
WorkingDirectory=/opt/clash-party
EnvironmentFile=/etc/clash-party-web.env
ExecStart=/usr/bin/xvfb-run -a --server-args=-screen 0 1440x1000x24 /opt/clash-party/node_modules/electron/dist/electron /opt/clash-party --no-sandbox
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

## 鉴权

- 首次使用 `PARTY_WEB_ADMIN_PASSWORD` 初始化 scrypt 哈希到用户数据目录的
  `web-mode-auth.json`（0600）；没有密码或密码少于 12 位时拒绝启动 Web 模式。
- 登录 `POST /api/login`，后续 API 使用 `HttpOnly; SameSite=Strict` session Cookie。
- 访问 `/` 未登录时只显示内嵌登录页；静态前端、`web-shim.js`、WebSocket 均要求会话。
- WebSocket 每个 `invoke` 消息还必须携带当前 session 的 CSRF token。
- 登录限制频率；Origin 校验。WebSocket 升级也校验会话和 Origin。
- 反向代理 HTTPS 时设置：

```bash
export PARTY_WEB_TRUST_PROXY=1
export PARTY_WEB_COOKIE_SECURE=1
```

Caddy 示例同 `deploy/Caddyfile.example`（反代到 127.0.0.1:8790）。
Mihomo external-controller 仍是本机管道/回环，不向公网开放。

## 已实现的功能范围

浏览器测试已经确认以下完整 UI 模块能加载并向 Electron 主进程发起真实 IPC：

- 整个侧栏和路由、代理组/节点页面
- Unbound DNS 设置、统计、日志、配置预览页
- DNS 记录页面、代理入口（listeners）页面
- 概览/规则/日志/连接/用量等其它桌面页面可通过相同桥接访问
- `window.electron.ipcRenderer.invoke/send/on/removeListener` 兼容 shim
- 主进程 → renderer 的实时事件白名单（traffic、memory、connections、logs、config updates 等）转发到浏览器
- `window.electron.process.platform`、`window.api.webUtils` 的基本 shim
- 浏览器文件选择适配：`getFilePath` 改成 `<input type="file">`，`readTextFile` /
  `readImageFileDataURL` 读取浏览器 File 对象；拖放资料可生成 `browser-file://...`
  虚拟路径并由 renderer 读取 File 内容；主题 CSS 导入会经 `writeTheme` 写入服务器

## 已知限制

这不是把 Electron 完全去掉，Linux 上仍需运行 Electron/Xvfb 和完整
`node_modules`。浏览器也无法提供真正操作系统级对话框：

- 原生“打开文件”已用浏览器文件选择/File API 替代；但 **保存文件对话框** 尚未全部适配，
  仍会尝试在 Electron 主机上弹窗，浏览器端无法接收保存结果。依赖真实本机路径的外部编辑器
  `openFile` 也不能代替浏览器下载
- 系统托盘、置顶浮动窗、原生菜单、应用退出/重启等桌面窗口行为不适用于浏览器页面
- 系统代理、TUN、防火墙等操作仍作用于服务器主机，而不是访问浏览器的设备；Linux
  服务器上通常没有这些权限/桌面服务，相关按钮可能失败
- 浏览器里 `window.close()` 不能关闭普通标签页；请使用退出登录/标签页关闭
- 不保证 Electron 官方 WebView 内嵌组件、插件视口等特殊 Electron API 与浏览器一致

因此这是“尽可能复用完整前端与 IPC 功能”的 Web 模式，并非把桌面 Electron 完全替换成
纯 Node 后端。对只管理 listeners/proxies 的轻量需求，使用独立 `server.mjs` 控制台更省
资源。
