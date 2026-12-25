---
name: proofbuddy-deploy
description: 用自然语言引导安装、升级或验收 ProofBuddy（ProofBridge）Hub、工作机 Bridge 和个人 MCP。适合本机、实验室 IP 加端口、VPN 或公网 HTTPS 部署。日常提交证明任务请用运行任务的技能。
---

# 部署并验收 ProofBuddy

你负责把网站部署到约定的机器，让用户能从实际使用的设备访问，确认工作机在线，验证个人 MCP。用用户的语言交流。用户只发来本文件时，先询问需求。文件本身不授予服务器、DNS、云账号或工作区权限。

## 先问清楚

先读已有回答和用户提供的环境信息。一次问完缺少的必要信息，允许自然语言回答，不要求用户填写配置表。可以这样开场：

> 想把网站装在当前电脑、实验室服务器还是公网服务器？是新装还是更新已有站点？如果是远端，请告诉我已配置的 SSH 主机别名或可用的连接方式。
>
> 哪些设备要访问？只在本机、同一内网或 VPN，还是互联网？希望用哪个 IP 和端口（建议 8080）？有没有域名，需要我配置 HTTPS 吗？
>
> 管理员叫什么（默认 admin）？密码由你在终端隐藏输入，还是使用已授权的密码管理器？请不要把密码发到聊天里。网站需要账号登录，是否允许其他人自行注册（默认关闭）？
>
> 哪台机器负责运行工具？要连接已有 Bridge，还是在指定工作目录新接入？准备使用 Codex、Claude Code，还是先做不消耗模型额度的 echo 测试？MCP 客户端在哪台机器上，是 Codex、Claude Code，还是两者都用？
>
> 需要常驻和开机启动，还是只临时试用？有什么现有服务或端口必须保留？

可从授权机器读取的地址、架构、可用端口和目录自行确认。多网卡时让用户选择能从客户端到达的地址。用户指定“仅本地”时全程留在本机。新建工作机连接需明确机器、工作目录和允许的执行方式；不要把网站所在的服务器默认当作工作机。用户只要网站时跳过配对并标明范围。

已有明确授权且必要信息齐全时，简述选定方案并直接执行。遇到缺少的权限、需要覆盖数据、开放外部入口或更改他人服务，仅为尚未授权的部分询问。不要反复要求确认。执行、验证和可逆修复由你完成。

## 准备

1. 先确认目标系统、CPU、服务账号、可用空间、现有服务、监听地址、代理及实例目录。有用户指定版本时优先使用；已有可信且匹配的离线包时校验并解压到新目录，跳过构建。Hub 和工作机可能需要不同平台的二进制。
2. **用户只发来本文件时**，默认从公开仓库 `https://github.com/Atingaii/ProofBuddy.git` 的 `main` 分支构建，不要求用户另发安装包、指定标签或提供 GitHub 凭据。在与目标同系统、同架构的联网构建机上准备 Git、Go 1.25.7+、Node.js 22+、npm 和 Make。使用新的临时目录，记录实际提交：

   ```bash
   build_dir="$(mktemp -d)" &&
     git clone --depth 1 --branch main https://github.com/Atingaii/ProofBuddy.git "$build_dir/ProofBuddy" &&
     cd "$build_dir/ProofBuddy" &&
     git rev-parse HEAD &&
     make hub-package
   ```

   构建成功后将 `dist/proofbuddy-hub-<系统>-<架构>.tar.gz` 送到目标机并解压到新目录。目标机离线但有联网构建机时也可这样做。若找不到可用的构建环境或无法获取源码和依赖，再请求匹配平台的离线包。不要将旧版论文快照当成支持新命令的安装包。
3. 以下命令在解压目录执行。核对 `./bin/proofbuddy start --help`、`pair --help` 和 `verify --help`。以普通服务用户运行。默认实例位于 `~/.proofbuddy`，多实例给每条 Hub 命令传相同的 `--dir /绝对路径`。目录权限 0700，私有文件 0600。不要打印完整配置、授权响应、Cookie、令牌或含凭据的日志。
4. 已有实例先确定原启动方式，无任务运行时再按授权安排停机和备份，保存旧程序、完整数据目录、JWT 密钥、代理和服务配置。新式实例升级后只执行 `serve`；原 `hub`、Docker 或 portable 维持原配置。不要重复初始化、调用可能重置密码的 `user`，或让两个进程打开同一数据库。故障时停掉新进程，成套恢复并复验旧服务。

## 安装网站

替换示例值，只选一种。把用户输入作为独立参数传递，不拼接成 shell 代码。按服务运行方式选择前台启动或独立初始化。

| 访问范围 | 前台首次启动 |
| --- | --- |
| 仅本机 | `./bin/proofbuddy start 8080 --admin admin` |
| 实验室或 VPN | `./bin/proofbuddy start 10.0.0.10:8080 --admin admin` |
| HTTPS 域名 | `./bin/proofbuddy start https://hub.example.org --admin admin` |

- 首次创建随机密钥、SQLite 和管理员。输入 12–72 字节密码。可让用户在目标机终端隐藏输入，或用获授权的秘密管理器向 `--password-stdin` 管道传入一行；`pair` 和 `verify` 也支持该参数。不要把密码放在命令参数、环境变量、对话、脚本或报告里。用秘密管理器时可自动完成后续认证。
- 仅本机使用 127.0.0.1。内网用服务器真实私有 IPv4，程序同时监听该 IP 与同端口回环，不需要代理。仅限受控内网或 VPN，按授权限定防火墙来源。不要开放公网明文登录或自动改成全网卡监听。客户端访问前核对路由和防火墙。
- 公网使用 HTTPS 域名，默认后端为 127.0.0.1:18089，冲突时新装加 `--upstream-port 19089`。在授权范围内配置 DNS、证书、整站反向代理及 WebSocket。合并实例中的 Caddyfile 片段，保留其他站点，校验完整配置再加载，勿给代理读取私有目录的权限。已有其他代理可用等价规则。HTTPS 站点仅对精确路径 `/mcp` 使用回环上游 Host（含端口），其余路径保留外部 Host。保留原有认证、来源校验和 SDK 防护。另需 IP 加端口入口时，优先通过 VPN 或 SSH 转发到回环，或配置用户认可的 IP 入口跳转至域名。跳转与可直接登录的 IP 站点要分开说明。无域名且未准备可信 HTTPS 时先提供安全的私网方案。
- 登录始终开启。默认禁止自助注册。仅用户明确同意在受控私网试用免验证注册时，首次命令加 `--registration trusted`。正式开放注册时加 `--registration /私有路径/turnstile.yaml`，用受保护文件提供 `turnstile_site_key`、`turnstile_secret`、`turnstile_hostname` 三个 YAML 字段，主机名与站点一致。缺少验证材料时先保持关闭并列为待办。已有站点调整策略需备份后修改实例 `hub.yaml` 的 `auth.registration` 并重启。不要为满足免登录要求移除认证。
- 常驻新装可将 `start 10.0.0.10:8080` 换成 `setup --site http://10.0.0.10:8080` 只初始化，再用 `serve` 启动。默认 Linux 用户服务可用下列命令，已有文件先核对。自定义目录需在 ExecStart 的 serve 后补相同的 `--dir`，避免启动另一实例。按授权处理用户会话退出后的常驻需求。

```bash
install -Dm755 bin/proofbuddy "$HOME/.local/bin/proofbuddy"
install -Dm644 deploy/proofbuddy-hub.service "$HOME/.config/systemd/user/proofbuddy-hub.service"
systemctl --user daemon-reload
systemctl --user enable --now proofbuddy-hub.service
systemctl --user is-active proofbuddy-hub.service
```

## 接入工作机

已有工作机先核对归属、名称、工作区与在线状态，能用就复用。新接入时，在 Hub 服务账号下运行以下命令。目录应为新建的私有目录，文件名不得已有。示例以管理员为端点所有者；其他账号请使用该账号登录后从设置中添加 CLI 端。

```bash
umask 077
mkdir -p "$HOME/.proofbuddy-pair"
./bin/proofbuddy pair --endpoint lab-work --out "$HOME/.proofbuddy-pair/lab-work.token"
```

使用已授权的安全文件传输，把配对文件送到目标工作机账号的独立私有目录。不要输出内容。24 小时内完成首次绑定，保留工作机的令牌和机器标识用于重连。确认接入成功后清理本次多余的中转副本。不要复制 Hub 数据库、JWT 或模型凭据。

在工作机上使用匹配平台的程序，从干净的服务环境启动。替换工作目录、地址、文件路径和端点名。避免继承其他实例的配置、令牌和机器标识。下面的 echo 仅用于明确授权的连通性测试，使用专用空工作目录，勿占用生产端点身份。

```bash
BRIDGE_NAME=lab-work BRIDGE_HUB_URL=http://10.0.0.10:8080 \
BRIDGE_CWD=/absolute/approved/workspace BRIDGE_RUNNER=echo \
BRIDGE_TOKEN_FILE="$HOME/.proofbuddy-pair/lab-work.token" \
BRIDGE_MACHINE_ID_FILE="$HOME/.proofbuddy-pair/lab-work.id" \
BRIDGE_SANDBOX=workspace-write BRIDGE_APPROVAL_POLICY=untrusted \
./bin/proofbuddy bridge
```

同机可用回环，跨机器使用可达的 VPN 或 HTTPS 地址。真实工作机根据用户选项配置运行器、工作区和审批策略，例如 Codex 用 `codex-app-server`，Claude Code 使用已配置的 ACP 适配器。检查工作机用户的 CLI 安装和登录状态，不擅自放宽权限。按需求配置独立的持久服务。不要以 echo 代替真实模型验收。

## 验收和交付

1. **用户入口**。在服务器检查回环 `/health`。从目标客户端或同一实际访问网络的另一台授权设备请求约定的 IP 加端口，例如 `curl -fsS --max-time 8 http://10.0.0.10:8080/health`，确认 JSON 状态 ok。打开首页、加载 JS、登录并确认管理员页。若有域名，同时验证证书、实际入口和重定向。公网 HTTPS 不向明文 IP 发送密码。只有服务器本机可用时明确标记客户端未验收。
2. **账号和注册**。检查 `/api/auth/config` 与约定一致。开放注册时在许可范围内验证新建普通账号和登录；需真人完成 Turnstile 时请用户操作，未完成前不宣称注册全链路通过。不要擅自在生产环境创建测试账号。
3. **机器和 MCP**。在 Hub 服务账号运行 `./bin/proofbuddy verify --endpoint lab-work`。检查退出码和每项结果。此命令验证网页资源、管理员、注册状态、个人 MCP 初始化、`proofbridge_get_context`、`proofbridge_list_endpoints`，并比对 Hub 和 MCP 里的同名在线端点 ID。首次读取个人接入配置可能创建该账号的 MCP 令牌，不自动轮换。只有明确不接工作机时用 `verify --hub-only` 并写明跳过项。
4. **真实客户端**。为用户指定的 MCP 客户端按其本人账号设置页配置，保留其他服务器配置。使用密码管理器或受保护的本地配置，禁止在聊天中输出令牌。HTTP 内网的 MCP 在服务器回环，个人电脑可使用 `ssh -N -L 127.0.0.1:8080:127.0.0.1:8080 user@10.0.0.10` 并保持隧道，端口随实际配置调整。HTTPS 使用域名的 `/mcp`。重新连接客户端，再从该客户端调用上述两个只读工具，核对本人身份和目标端点。服务端 SDK 通过不代表实际客户端已配置。
5. **实际运行**。对于授权的 echo 测试端点，第 3 步直接使用 `./bin/proofbuddy verify --endpoint lab-work --echo`，它会创建一条可见的测试对话并核对 WebSocket 返回内容。普通验收不创建对话。对于实际工作端点，按用户授权在测试目录做一次不修改文件的对话，确认收到预期结果。真实模型会消耗额度，按授权执行。新装常驻服务再验证一次重启和重新连接。排查失败时按地址、监听、代理、防火墙、账号、端点、客户端分层修复并复测，不重复发令牌或连续尝试密码。
6. **汇报**。给出可直接打开的实际 URL、测试来自哪台设备、账号名、注册策略、机器/工作区、MCP 客户端、服务管理和备份位置。逐项列出已通过、失败、未验证及原因。没有用户网络、授权或设备时只报告实测范围，列出最少的剩余动作。不得输出密码、JWT、Cookie 或任何令牌。
