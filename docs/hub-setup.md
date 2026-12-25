# ProofBuddy 网站部署

**让 Agent 部署**。把[部署技能](../deploy/proofbuddy-deploy/SKILL.md)发给可执行终端命令的 Agent。它会询问目标、账号、安全策略和要连接的设备，默认从 GitHub 的 `main` 构建。没有可联网的构建机时，再提供匹配平台的离线包。请在终端隐藏输入密码，勿把秘密发到聊天。

**自己部署**。已有程序时直接看[首次启动](#首次启动)。更新既有服务请先看[已有服务](#已有服务)。Hub 提供网站，工作目录和模型凭据留在运行 Bridge 的机器。

## 准备二进制

拿到与目标服务器操作系统和 CPU 匹配的文件后，可跳过构建。在当前源码目录自行构建需要 Go 1.25.7+、Node.js 22+、npm 和 Make。

```bash
make build-all BINARY=bin/proofbuddy
./bin/proofbuddy start --help
```

**离线服务器**可在同系统、同架构的构建机执行 `make hub-package`，代替上面的构建命令。
将生成的压缩包传到服务器后解压到空目录。以 Linux amd64 为例：

```bash
mkdir proofbuddy-server && tar -xzf proofbuddy-hub-linux-amd64.tar.gz -C proofbuddy-server
cd proofbuddy-server
./bin/proofbuddy start --help
```

包内包含程序、部署技能、部署指南、设计说明和用户服务模板，其他参考链接指向源码仓库中的文档。
无需在目标机安装 Go、Node 或 npm。内网直连无需代理。运行实际模型的工作机需准备对应 CLI。

手动部署时，服务器只需复制 `bin/proofbuddy`。以下示例均从包含 `bin/` 的目录执行。
使用将来运行服务的普通账号。默认实例目录为该账号的 `~/.proofbuddy`。

## 首次启动

| 使用场景 | 命令（三选一） | 浏览器入口 |
| --- | --- | --- |
| 仅本机 | `./bin/proofbuddy start 8080` | http://127.0.0.1:8080 |
| 实验室内网 | `./bin/proofbuddy start 10.0.0.10:8080` | http://10.0.0.10:8080 |
| 公网 | `./bin/proofbuddy start https://hub.example.org` | 配好代理后使用 HTTPS 域名 |

将地址换成服务器的实际私网 IPv4 或域名。首次按提示输入两次管理员密码（12–72 字节），终端不回显。
默认管理员为 `admin`，首次可加 `--admin operator`。新实例自动创建密钥、数据库和管理员，不保存明文密码。

按 Ctrl+C 停止。以后只需 `./bin/proofbuddy start`，使用已有配置和账号。首次未指定地址时默认 127.0.0.1:8088。
端口占用或 IP 不属于本机时先排查，不会自动改为全网卡监听。多实例需使用不同端口和 `--dir /私有目录`，
后续命令均使用该目录。已有目录不会被重新初始化。密码管理器可用 `--password-stdin` 传入一行密码。

### 内网直连

服务器监听指定私网 IP 和同端口 127.0.0.1。仅在可信内网或 VPN 使用明文 HTTP，
防火墙只放行所需来源和端口。在服务器执行 `curl -fsS http://127.0.0.1:8080/health`，
再从使用者电脑打开内网 IP 加端口并登录。网页访问无需隧道。

MCP 模板使用服务器回环地址。若客户端在个人电脑，可保持以下 SSH 转发，替换地址和账号。
电脑本地端口已占用时改第一个端口，并同步修改该客户端配置。

```bash
ssh -N -L 127.0.0.1:8080:127.0.0.1:8080 user@10.0.0.10
```

### 账号和自助注册

登录始终需要账号。首次安装时可选以下参数，重启无需重复指定。

- 默认 `--registration closed` 禁止自行注册。
- 仅在受控试用内网可显式使用 `--registration trusted` 开启免 Turnstile 注册，HTTPS 模式拒绝此选项。
- 正式开放注册用 `--registration /私有目录/turnstile.yaml`。文件权限 0600，包含 `turnstile_site_key`、`turnstile_secret` 和与访问主机名一致的 `turnstile_hostname` 三个 YAML 字段。配置会写入实例私有文件。真实注册需在浏览器完成 Turnstile 验证。

已有实例先备份，再修改 `hub.yaml` 下的 `auth.registration` 并重启。用 `/api/auth/config` 核对生效状态。

### 接入工作机和验收

在 Hub 主机上运行。首条命令仅用于新机器，将配对令牌写入新的 0600 文件，保留已有凭据。

```bash
./bin/proofbuddy pair --endpoint lab-work --out "$HOME/.proofbuddy/lab-work.token"
```

在 24 小时内将文件安全送至目标机，按[工作机接入说明](../deploy/proofbuddy-deploy/SKILL.md#接入工作机)配置相同端点名、令牌文件和独立机器标识。确认在线后从 Hub 主机验收。

```bash
./bin/proofbuddy verify --endpoint lab-work
```

验收会检查首页、脚本资源、管理员、注册策略、个人 MCP 的两个只读工具及在线端点 ID。首次读取个人接入配置可能生成 MCP 令牌。授权的 echo 测试端点可加 `--echo` 创建测试对话并验证 WebSocket 往返。只部署网站时用 `verify --hub-only`，跳过工作机。还需从实际用户设备检查网页和 MCP 客户端。

### Linux 常驻运行

以下适用于默认目录、已提供 systemd 用户会话的 Linux 主机。把仓库的
[用户服务文件](../deploy/proofbuddy-hub.service) 一并复制到服务器。先停止此前的前台进程。
新装前确认下列目标文件名未被其他部署使用。

```bash
install -Dm755 bin/proofbuddy "$HOME/.local/bin/proofbuddy"
install -Dm644 deploy/proofbuddy-hub.service "$HOME/.config/systemd/user/proofbuddy-hub.service"
systemctl --user daemon-reload
systemctl --user enable --now proofbuddy-hub.service
systemctl --user status proofbuddy-hub.service
```

如需退出 SSH 后继续运行或开机即启，请让管理员为服务账号启用 lingering。
自定义目录时，在服务文件的 `serve` 后追加 `--dir /绝对路径`，然后重新加载配置并重启。
故障时用 `journalctl --user -u proofbuddy-hub.service -n 60` 查看日志。

### 公网 HTTPS 或可选内网代理

本机和内网直连跳过本节。公网 HTTPS 和显式配置 `--upstream-port 19089` 的内网代理模式会生成 `~/.proofbuddy/Caddyfile`，仅包含本站的代理片段。
公网默认上游为 127.0.0.1:18089，可用 `--upstream-port` 指定其他空闲端口。同机 Caddy 负责转发整站（含 WebSocket、静态资源、API、MCP）。先核对 Hub 健康，再检查片段。

```bash
caddy validate --adapter caddyfile --config "$HOME/.proofbuddy/Caddyfile"
```

将片段内容合并到现有 Caddy 配置，保留其他站点，勿将私有实例目录授权给代理。
如使用系统 Caddy 默认路径，在目标机确认没有重复站点、端口冲突后执行：

```bash
sudo caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile &&
  sudo systemctl reload caddy
```

首次安装还需启动 Caddy。使用其他反向代理时，按片段中的上游地址代理整站，保留 Host、
转发协议与 WebSocket 升级。上游始终仅监听回环。
HTTPS 的 `/mcp` 精确路径单独将 Host 设为实际回环上游（如 `127.0.0.1:18089`），
与 MCP SDK 的回环主机检查保持一致。生成的 Caddyfile 已包含该规则，旧代理需手动合并。

- **内网**仅接受私有 IPv4 地址。代理绑定该 IP，需确认它实际属于服务器。HTTP 没有传输加密，
  仅限受控内网或 VPN，并限制防火墙来源。需要传输加密时使用 HTTPS 域名。
  MCP 指向回环上游，SSH 转发时使用实际的上游端口。
- **公网**使用 HTTPS 域名。先配置 DNS、证书和防火墙，常规 Caddy 自动证书部署需安排 80/443 入口。
  Cookie 带 Secure 标志，浏览器和 MCP 共用 HTTPS 入口。登录请使用最终域名。

通过最终入口查看 `/health` 和首页，登录后确认能打开管理员用量页。
在设置中添加 CLI 端，在私有工作机按页面提示连接 Bridge。若目标服务器仅上传了 Hub，
可自行复制匹配工作机平台的二进制，用页面提供的令牌运行 `connect` 并显式指定 `--hub`。
验证一次实际对话。邮件、模型登录和客户端安装包按需另配。

## 维护与恢复

- **重启**用 `serve` 或 `systemctl --user restart proofbuddy-hub.service`。同一目录只运行一个 Hub。
  若启动提示端口占用，先查明占用者。已成功初始化的实例无需再次创建账号。
- **备份**在无运行任务时停服，完整复制私有目录（含 `hub.yaml`、`hub.db` 和可能存在的 SQLite 辅助文件）
  并保留原二进制。目录权限 0700，文件 0600。保护备份，密钥同时用于现有会话及加密数据。
- **升级**停服备份后替换可执行文件，按原命令启动，复查登录、历史和端点。回滚时停服并成套恢复
  原目录和原程序。目录缺失、权限不当或配置损坏时，先检查服务账号和 `--dir`，再从备份恢复。
- **额外管理员**先确认目标账号已经存在，再按[管理员说明](dev-workflow.md#additional-administrators)
  在实例 `hub.yaml` 的 `auth` 下配置 `admin_usernames` 并重启。勿直接改首个管理员名或密钥。
- **更改入口**停服并备份，配套修改 `gateway.host`、`gateway.port`、`hub.cookie_secure`、`automation.public_url`、
  `automation.mcp_url` 和代理。直连的 host 使用指定私网 IP，代理模式使用 127.0.0.1。私网 HTTP 的 MCP 基址为 `http://127.0.0.1:Hub端口`，
  本机和公网留空。仅 HTTPS 将 Cookie 设为 Secure。修改后重启并更新客户端地址。

## 已有服务

之前用 `setup` 创建的内网代理实例会保留原代理。切换直连需先停止对应代理站点并按上节更新监听和 MCP 配置。
原先使用 `hub` 的站点继续用原命令、环境文件和数据库。
`setup` 只创建独立的新实例，不导入账号和历史。`user` 使用旧配置且可能修改同名账号密码，
不要把它作为新实例的安装或升级步骤。旧部署详见[完整部署参考](deployment.md)和
[实验室 8088 复现](deployment-8088.md)。实现边界见[设计说明](features/hub-setup.md)。
