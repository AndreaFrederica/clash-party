# Clash Party Web Console

独立、带鉴权的 Linux Web 控制台。它直接管理 Mihomo 核心，不依赖 Electron
桌面窗口，也不是把 Electron IPC 暴露到公网。

> 如果需要尽可能完整的 Clash Party 功能（全部现有 Electron 页面），另见
> [`WEB-MODE.md`](./WEB-MODE.md)：它通过鉴权 HTTP/WebSocket IPC 桥让原始 React UI
> 在浏览器中运行。本文件介绍的 `server.mjs` 是更轻量的独立管理台。

## 功能

- 管理员登录、scrypt 密码哈希、随机 session Cookie、CSRF 校验、登录限速
- 管理标准 Mihomo `listeners`：Mixed / HTTP / SOCKS5、监听端口、独立用户名密码、UDP
- 出口目标从当前 Mihomo 的实际代理组/节点列表选择；选择代理组后可在网页切换组内节点
- 代理组与节点列表、Selector 切换
- 概览：核心状态、PID、版本、流量总量、活动连接、代理入口数量、核心日志
- 活动连接：域名、软件来源、链、流量

## 前置

- Linux + Node.js 20 或更新版本
- Mihomo（MetaCubeX 或本 fork）可执行文件，建议放在 `/usr/local/bin/mihomo`
- 一个源 `config.yaml`（订阅配置）。Web 控制台不会修改它，而是生成独立的运行时配置
- `Country.mmdb` / `geosite.dat` 等 Mihomo 数据文件放在 `MIHOMO_HOME`

## 安装

```bash
sudo useradd --system --home /var/lib/clash-party-web --shell /usr/sbin/nologin clashweb
sudo mkdir -p /opt/clash-party/web-console /etc/mihomo /var/lib/clash-party-web
# 将本目录内容复制到 /opt/clash-party/web-console
cd /opt/clash-party/web-console
sudo npm install --omit=dev
sudo cp .env.example /etc/clash-party-web.env
sudo chmod 600 /etc/clash-party-web.env
sudo chown -R clashweb:clashweb /var/lib/clash-party-web
sudo editor /etc/clash-party-web.env
```

至少设置 `PARTY_WEB_ADMIN_PASSWORD`、`MIHOMO_BIN`、`MIHOMO_CONFIG`、`MIHOMO_HOME`。
建议生成随机密码：

```bash
openssl rand -base64 24
```

首次启动会把管理员用户名/密码哈希写入 `$PARTY_WEB_DATA/web-auth.json`（权限 0600）。
之后可删除环境变量里的明文密码。重置密码：

```bash
PARTY_WEB_RESET_PASSWORD=1 PARTY_WEB_ADMIN_PASSWORD='new-long-password' ...
```

## 启动

```bash
cd /opt/clash-party/web-console
sudo -u clashweb set -a; . /etc/clash-party-web.env; set +a
sudo -u clashweb /usr/bin/node server.mjs
```

或安装 systemd：

```bash
sudo cp deploy/clash-party-web.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now clash-party-web
sudo journalctl -u clash-party-web -f
```

默认只监听 `127.0.0.1:8790`，不要直接把该端口暴露公网。用 Caddy/Nginx 提供 HTTPS，
并把 `PARTY_WEB_TRUST_PROXY=1`、`PARTY_WEB_COOKIE_SECURE=1` 打开。Caddy 示例见
`deploy/Caddyfile.example`。

## 工作方式

1. 读取 `MIHOMO_CONFIG` 源 YAML（只读）。
2. 在 `$PARTY_WEB_DATA/runtime.yaml` 生成运行时配置：
   - 保留订阅/源配置的 proxies、proxy-groups、rules、DNS 等；
   - 合并 Web 控制台保存的 `listeners`；
   - 自动设置仅监听 `127.0.0.1` 的随机外部控制器端口和随机 secret。
3. 启动 `mihomo -d $MIHOMO_HOME -f $PARTY_WEB_DATA/runtime.yaml`。
4. 浏览器只能通过登录后的控制台 API 访问；Mihomo controller 本人不对浏览器暴露。

`$PARTY_WEB_DATA/web-state.json` 保存 listeners 与管理端口，敏感文件权限 0600。

## sub2api 用法

为每个目标出口建一个 listener，例如：

```text
sub2api-jp    127.0.0.1:11080  HTTP   出口 = 🛫 Kumopass
sub2api-media 127.0.0.1:11081  Mixed  出口 = 🌍 国外媒体
```

在 sub2api 后台添加代理 URL（UI 中直接显示）：

```text
http://s2a_jp:密码@127.0.0.1:11080
socks5h://s2a_media:密码@127.0.0.1:11081
```

若控制台与 sub2api 都在 Docker：连接同一私有 Docker network，Mihomo 的 listener
监听 `0.0.0.0` 或容器网络 IP。**非回环地址强制要求设置监听器用户名和密码**；容器端口
不要发布到公网。

## 安全说明

- 所有 `/api/*`（除登录/健康检查）都需要有效 session；写操作还要求 `X-CSRF-Token`
- Cookie：`HttpOnly; SameSite=Strict; Path=/`，HTTPS 环境加 `Secure`
- 登录连续失败限速，成功后轮换 session
- 响应带 CSP、禁止 iframe、no-store、nosniff
- 服务器只暴露控制台静态前端和受控 API；不转发任意路径到 Mihomo controller
- 反向代理必须透传原始 Host/Proto（Caddy 默认支持），并设置 `PARTY_WEB_TRUST_PROXY=1`
- 原生 electron 桌面功能（系统代理、TUN、通知、文件选择等）不在本 Web 控制台范围内
