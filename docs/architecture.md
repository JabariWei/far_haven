# FarHaven（远栖）技术架构

本文说明远栖各层如何隔离、数据和流量怎么走，以及目前已知的限制。部署步骤见 [README](../README.md)。

## 1. 设计目标

- **同一实例，两种交互。** 远程桌面传输 GNOME 的画面和输入，供 Chrome、Claude 桌面版等图形应用使用。数据工作台传输终端输出和对话事件，由浏览器在本地渲染可选取的文本、代码、表格和图表。两者使用同一个 Fedora 实例、项目目录、账号和代理出口。
- **环境统一、可预测。** 时区、语言、浏览器语言、网络出口在容器里固定下来，不随宿主机变化。
- **桌面出站代理。** 默认拒绝直接出站，代理不可用时阻断外网。上游代理软件自身的分流和宿主机执行的任务不在控制范围内，见第 3 节。
- **重活交回宿主机（可选）。** 开启 `hostrun` 后，Claude 可以把编译、转码等重任务交给宿主机执行（"大脑在容器，身体在宿主机"）。这一项会改变隔离边界，见第 9 节。

## 2. 总体结构

```
宿主机（macOS / Windows / Linux）
 ├─ 浏览器 ──► 127.0.0.1:8787（Rust 面板与工作台）── Docker exec 标准流 ──► desktop
 ├─ 浏览器 ──► 127.0.0.1:实例端口（Selkies 网页客户端）
 ├─ 代理软件：SOCKS5 端口（例如 7890）
 ├─ 远程登录 sshd（仅开启 hostrun 时使用）
 └─ Docker Engine
     ├─ net 容器（ghcr.io/sagernet/sing-box）
     │    持有 NET_ADMIN 和 /dev/net/tun；整个网络命名空间归它
     │    只将容器的 3000 端口发布到宿主机回环地址
     └─ desktop 容器（goldcage-desktop，本仓库构建）
          network_mode: service:net（共用 net 的网络，自己没有网卡，也没有网络权限）
          工作台 → abc 用户 → Zsh PTY / Claude Code 结构化对话
          Selkies → Xvfb :1 → Mutter 虚拟显示器 → GNOME Shell → 桌面应用
          /config                          ← 数据卷（DATA_VOLUME，每套一个）
          /skills、/workspace/{Desktop,Downloads,code} ← 宿主机目录（可选，可读写）
```

### 组成部分

| 部分 | 来源 | 作用 |
|---|---|---|
| `ghcr.io/sagernet/sing-box:v1.14.10` | `proxy/gateway/Dockerfile` 本地构建 | `net` 容器：nftables 断流保护和 TUN 网关 |
| `lscr.io/linuxserver/webtop:fedora-xfce` | 按多架构摘要拉取 | 复用 Fedora 45、s6 和 Selkies 运行时，不启动 XFCE 会话 |
| `goldcage-desktop` | `desktop/Dockerfile` 本地构建 | `desktop` 容器：Fedora GNOME Shell、Mutter、GNOME 应用、开发工具、Claude 和 Chrome |
| 数据卷（`DATA_VOLUME`，新安装默认 `desktop_config`） | `docker volume create` | 挂在 `/config`：登录状态、Chrome 资料、Claude Code、SSH 密钥、身份文件（`.machine-id`、`.identity`） |
| `proxy/sing-box.json` | 由 `.example` 复制 | 网关配置：上游代理端口、DNS、路由 |
| `.env` | 由 `.env.example` 复制 | 主机名、端口、内存上限、缩放倍率、数据卷和共享目录 |

### 工作台的会话边界

- **访问入口**：单管理员登录面板，通过同源 WebSocket 建立连接。终端是 `/api/instances/{name}/terminal?slot=1`（槽位 1–4），对话是 `/api/instances/{name}/chat`。握手要求同源 `Origin`，首帧须在 5 秒内传面板会话，URL 不含凭证。每次启动前验证登录和实例，向实例转发输入前再次检查登录。面板会话不转发给实例。一个面板最多同时打开 8 条工作台连接，单帧最多 64 KiB。
- **执行边界**：Rust 选择就绪实例的 `desktop`，固定以 `abc` 在 `/workspace/code` 启动适配器，程序随服务编译打包。标准输入输出逐行传递 JSON，不在容器中开放新的网络服务。浏览器不能指定 Docker 参数、宿主机命令或容器用户。网关的出站策略对工作台和图形应用一致。
- **终端**：每个槽位对应一个独立的伪终端，浏览器只渲染字符和控制序列。切换设备时由新连接接管同一槽位；旧连接停止发送输入。断开连接和终止 shell 是两种操作。重连时回放有限的输出，不重发按键。停止或重建 `desktop` 会结束正在运行的进程。
- **对话**：每个实例在 `/config/.local/state/stillbay/` 保存工作台会话及有限的明文历史，随 `/config` 卷备份。每个会话有独立的 Claude Code 会话标识、修订号和回合锁。只有成功的回合提交到工作台历史；Claude Code 自己的记录由 CLI 管理。单次提问最多 16 KiB（UTF-8）。终端中已有的交互会话与工作台对话相互独立。
- **显示**：使用工作台无需建立桌面视频连接。当前就绪检查仍依赖 GNOME 桌面服务，关闭视频页面不会停止 GNOME。远程部署仅使用工作台时，只需转发面板端口。连接方法见 [服务器说明](server.md)。

### 数据工作台：内容与操作

对话适配器用固定的系统提示向 Claude Code 声明浏览器支持的格式。用户问题仍从标准输入传递。浏览器按 `user`、`delta`、`done` 等事件更新当前回合；重新进入时，从 `history` 读取原始文字并使用同一套组件重绘。历史里不保存 HTML、图表截图或浏览器组件状态。

- **消息**：用户原文按纯文本展示。助手回复中的 Markdown 解析为受限节点；普通代码围栏显示代码，`diff` / `patch` 围栏显示增删。远程图片仅显示说明，显式 HTTP(S) 链接由用户选择是否打开。
- **数据**：`openui-lang` 围栏只支持[展示语法子集](server.md#对话中的数据卡片)。解析失败或超限时保留原文。模型返回的标签、数值和进度都是消息内容，不能修改实例状态或发起请求。
- **操作**：连接状态、停止生成、会话管理和审批由工作台自身提供。`tool` 事件与文本增量分开处理。浏览器只能回传一次性标识和允许或拒绝的决定，不能借此修改执行参数、指定 Claude Code 会话标识或保存永久授权。

### 会话和执行协议

管理服务将聊天适配器与工具模块编译进二进制。启动时先通过标准输入发送两段固定长度的程序，随后才传递会话消息。引导程序只加载服务端内嵌的内容，避免把整段源码放进宿主机命令行。终端通道继续使用独立的 PTY 适配器。

登录后默认读取 `main`（沿用 `chat.json`）。`sessions` 返回当前工作台会话和列表，浏览器可发送 `create`、`select`、`rename`、`delete`。切换成功先发 `selected`，再发 `history`、`ready` 和更新后的列表；管理失败只发 `management_error`。同一会话有新回合或修订号已过期时，旧页面不能覆盖历史。

普通 `send` 使用空工具列表。显式发送 `tools: true` 时，适配器使用 Claude Code 双向 `stream-json`、受限模式、固定六个工具和逐项询问规则。CLI 的 `can_use_tool` 控制请求在适配器中绑定原始参数、当前进程和随机标识。浏览器的 `decision` 经同源、登录和帧校验后交给该连接的适配器。审批过期、重复决定或其他连接发送的标识不能获得授权。参数过长时拒绝整个请求，不截断后再批准。

工具结果以受限的纯文本预览显示。工作台历史只额外记录工具名及最终状态，不保存可重用的审批请求。工具输入、输出仍可能出现在模型的回答和 CLI 自己的历史里。断开连接时，纯问答可以后台完成，工具回合终止；文件系统不随对话回滚。

### 项目文件与预览

工作台通过 `POST /api/instances/{name}/project` 提交单次操作。Rust 校验登录、实例就绪状态和操作参数后，以 `abc` 在 `/workspace/code` 下启动短生命周期的适配器。固定引导和内嵌源码来自面板二进制。请求是数据，不能指定宿主机命令、容器、解释器或外部主机。没有新增实例监听端口或宿主机挂载。

- `list`、`read`、`create`、`mkdir`、`write`、`rename`、`delete` 只接受工作区相对路径。写入时核对读取时得到的内容版本，冲突后由用户处理。编辑器、终端与 AI 操作共享磁盘；版本检查不能替代外部程序之间的文件锁。
- `git_status`、`git_diff`、`git_stage`、`git_unstage` 分开传递仓库目录和仓库内相对路径。浏览器不拼接 Git 命令，暂存操作只针对选中的变更。
- `preview_file` 读取项目文件，`preview_http` 只向实例回环地址的指定开发端口请求一次。HTML 先过滤，再在浏览器中通过受限沙盒显示。面板认证信息不传给开发服务。预览展示的是已保存的内容，不会将编辑器草稿写入磁盘。

## 3. 网络层

**默认外网路径**：desktop 的外网连接 → `tun0`（sing-box，gVisor 协议栈，`auto_route` + `strict_route`）→ SOCKS5 → 宿主机 `host.docker.internal:<端口>` → 宿主机代理 → 互联网。

- **DNS**：`/etc/resolv.conf` 只读挂载的 `1.1.1.1 / 8.8.8.8` 是桌面发起查询时的目标。sing-box 拦截这些查询，经同一个 SOCKS5 代理连接 Google Public DNS 的 DoH 服务（校验 `dns.google`）。主地址 `8.8.8.8` 超时（2.5 秒）、连接失败或返回 `NOERROR`、`NXDOMAIN` 以外的状态时，改试 `8.8.4.4`。两者都不可用时不直连。仅查询 IPv4，`host.docker.internal` 单独使用本地解析。网关健康检查只验证断流保护和隧道，不代表上游 DNS 可用。
- **DNS 乐观缓存**（`dns.optimistic`，需要 sing-box 1.14 及以上）：缓存过期的记录先照常返回，同时在后台刷新，最多沿用 1 小时。宿主机代理短暂不可用时，常用域名照样能解析；代理一恢复，连接就能立刻建立，程序不会因为 DNS 失败（`EAI_AGAIN`）而放弃。
- **改了 `proxy/sing-box.json` 后**：执行 `docker kill -s HUP goldcage-net-1` 就能热加载。不要重启 `net` 容器，桌面容器共用它的网络，重启会把桌面一起断网。
- **断流保护与出口校验（`guard-v2`）**：`proxy/gateway/gateway.sh` 校验单一 SOCKS5 出站，给代理套接字设置 `routing_mark`。在共享网络命名空间中，`nft` 以单次事务加载 `inet goldcage`，出站默认丢弃 IPv4 和 IPv6。只放行回环（排除 Docker 内置 DNS `127.0.0.11`）、`tun0`、已建立的桌面端口 3000 回包、探针标记（`7452`）发往指定代理 TCP 端口的探测流量，以及带标记、且代理 IP 位于 `@verified` 集合内的 TCP 代理端口和 UDP 中继。`@verified` 集合启动时默认为空，只有 `egress.py` 并发通过同一 SOCKS5 代理探测 `myip.ipip.net`、`ipv4.icanhazip.com/cdn-cgi/trace` 和 `www.cloudflare.com/cdn-cgi/trace`，确认三者均为公网 IP、IPv4 出口一致、Cloudflare 地区一致、且不命中 `BLOCKED_EGRESS_COUNTRIES`（默认 `CN`）、满足可选的 `ALLOWED_EGRESS_COUNTRIES` 与 `EXPECTED_EGRESS_IPV4` 时，才写入 45 秒短期放行记录（每 15 秒复检；失败立即清空集合，5 秒后重试）。若宿主机代理处于规则分流模式导致部分站点直连中国 IP，桌面外网会被自动阻断；需将上游切换为全局模式，或为远栖单独配置一个全局监听端口。
- **启动与恢复**：规则生效后才启动 sing-box。Compose 等待 `net` 健康，桌面入口还要等 `tun0` 出现，覆盖 Docker 自行重启时的启动顺序。健康检查只看防火墙和 TUN，代理离线不会触发容器重建。每条新连接重拨同一上游；sing-box 进程退出后由网关在原命名空间重新拉起，期间防火墙保留。整个 `net` 容器被删除、重建或手动重启不等同于上游故障，可能需要同时重建桌面。
- **改不了路由**：desktop 容器没有 `NET_ADMIN`，用 sudo 也改不了路由、关不掉 TUN。程序里也没有 `HTTP_PROXY` 之类的明文代理变量。
- **WebRTC**：Chrome 和 Claude 桌面版的启动参数里带 `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`。
- **内网**：`route_exclude_address` 只影响路由，不再是防火墙白名单。桌面移除 `NET_RAW`，无 `NET_ADMIN`，无法直接发送原始帧或设置代理标记。默认阻断主动直连内网；显式配置 `ALLOW_HOSTRUN_SSH=1` 才为 Docker 宿主机的私网 IPv4 开放 TCP 22。
- **多实例地址冲突**：若 Docker 网桥已占用模板的 `172.19.0.1/30`，网关自动尝试 `10.255.255.1/30`。仅改写运行时副本，两个候选都不可用时拒绝启动 TUN。手动设置其他 TUN 地址时应避开 Docker 网段。

### 代理协议：运行时 SOCKS5，构建时 HTTP

| 阶段 | 协议 | 谁在用 | 配置 |
|---|---|---|---|
| 运行时（桌面外网连接） | SOCKS5 | sing-box 网关将 tun0 接管的连接转给上游代理 | `proxy/sing-box.json` 中唯一的 `upstream-proxy` 出站 |
| 构建镜像时（下载 Claude 桌面版、Chrome、RPM 包） | HTTP | 构建过程中的 DNF、curl，通过 `HTTP_PROXY` 等构建参数 | `.env` 的 `PROXY_URL` |

- **运行时为什么用 SOCKS5**：网关在网络层接管所有流量，交给上游的不只是网页，还有 git 的 SSH（22 端口）、WebSocket、各种 API。SOCKS5 是与内容无关的通用转发，任意端口的 TCP 都能转，协议本身也支持 UDP。HTTP 代理只能用 CONNECT 隧道转非网页流量，不支持 UDP，有的还只放行 443 端口。
- **运行时为什么不用 `HTTP_PROXY` 环境变量**：有的程序不读它，会绕过去直连；有的程序会把它暴露出去。在网络层强制接管不依赖程序配合，断流保护才可靠。
- **构建时为什么用 HTTP**：构建用的临时容器里没有 sing-box，通过环境变量告诉 DNF、curl 使用 HTTP 代理。
- **对代理软件的要求**：
  - 代理软件运行在本机，`server` 固定为 `host.docker.internal`。在容器里看，`127.0.0.1` 是容器自己，不是宿主机。
  - 默认用同一个端口既当 SOCKS5、又当 HTTP，所以需要"混合端口"。Clash / Mihomo、Karing、v2rayN 等软件的默认端口就是这种。
  - 如果你的软件把两种协议分在两个端口：`sing-box.json` 填 SOCKS5 端口，`PROXY_URL` 填 HTTP 端口。
  - 向导不收集上游账号密码，需要时手动编辑 `upstream-proxy` 的 `username` / `password`。
  - 代理在局域网另一台机器上时，把 `server` 和 `PROXY_URL` 改成那台机器的地址，那台机器的代理要允许局域网连接。首次运行 `start` 或新建实例时直接填 `IP:端口` 即可。已实测：Windows 11 用局域网里 Mac 上的 Karing。
- **UDP**：能不能经 SOCKS5 转出去，取决于代理软件对 SOCKS5 UDP 的支持。在维护者的环境里（macOS + Karing）实测 UDP 转不出去。影响很小：
  - Claude、Chrome、git 都走 TCP；
  - DNS 走 DoH（TCP），不受影响；
  - 网页的 QUIC（HTTP/3）会自动退回 TCP；
  - 只有网页语音、视频通话这类必须走 UDP 的功能用不了。
  
  TUN 已接管的 UDP 连接也没有直连回退。

## 4. 环境与身份层

| 项目 | 做法 | 位置 |
|---|---|---|
| 时区 / 语言 | 固定 `America/Los_Angeles`、`en_US.UTF-8`，写进 `/etc/timezone`、`/etc/default/locale`（只读）和 `/etc/environment` | `compose.yaml`、`Dockerfile`、`05-locale-proxy` |
| machine-id | 每台安装首次启动随机生成，存为 `/config/.machine-id`，每次启动复制到 `/etc/machine-id` | `10-identity` |
| 主机名 | 启动脚本首次运行时随机生成（常见英文名加常见后缀，例如 `maya-desktop`），写进 env 文件的 `BOX_HOSTNAME`，之后不再变。容器没有改主机名的权限，所以必须在宿主机上、容器创建前定下来 | `mac/lib-instance.sh`、`compose.yaml` |
| 硬件身份 | 容器首次启动时，从常见商用机型（Dell OptiPlex、联想 ThinkCentre、惠普 EliteDesk / ProDesk、华硕 PN 等）里随机选一款，按该厂商真实的格式生成序列号，UUID 随机，存进 `/config/.identity`（仅 root 可读），之后每次启动沿用 | `10-identity` |
| DMI 覆盖 | 只有 Docker 虚拟机提供 DMI 时才用到：启动脚本检测到后启用 `compose.dmi.yaml`，用 tmpfs 盖住 `/sys/devices/virtual/dmi/id`，写入上面那套硬件身份。Docker Desktop for Mac 的虚拟机没有 DMI，这一层不起作用 | `compose.dmi.yaml`、`10-identity` |
| 会话环境变量 | 桌面会话启动前，清掉容器配置、Selkies 画面参数和底座内部变量（`SELKIES_*`、`TITLE`、`LSIO_*`、`S6_*` 等），并从 PATH 去掉底座内部目录。身份信息和宿主机路径根本不再通过环境变量传进容器 | `desktop/root/defaults/startwm.sh` |
| 卷名与占位目录 | 卷名会出现在 `/proc/self/mountinfo` 里；未设置的共享目录挂项目独立的命名卷（`<项目>_scratch-*`），不挂宿主机路径 | `compose.yaml` |
| 网页标题 | `UI_TITLE`（默认 `Desktop`），也是 Chrome"安装为应用"时的默认名字。它也会出现在 Selkies 进程的环境里，所以默认不用项目名；安装时可以在 Chrome 的对话框里改名 | `compose.yaml` |
| 硬件可见性 | 容器看到的是 Docker 虚拟机：CPU 没有型号，核数和内存是虚拟机分配的；没有 Wi‑Fi、蓝牙设备 | Docker Desktop |
| Chrome 语言与同步 | 托管策略：`ApplicationLocaleValue=en-US`、`ForcedLanguages`、`SpellcheckLanguage`，禁止同步 `preferences` | `desktop/root/etc/opt/chrome/policies/managed/` |
| Chrome 首选语言 | 每次启动把 `Preferences` 里的 `accept_languages` 改回 `en-US,en`，并清掉同步带进来的中文项 | `30-user-setup` |
| 输入法 | 容器里不运行任何输入法进程。中文由宿主机的输入法组字，经 Selkies（`desktop/gnome-input.cjs`）送入 GNOME Wayland `gtk-im-context-simple` | `30-user-setup`、第 7 节 |

**为什么这样随机。** 代码一开源，所有人都知道默认值和生成规则。所以要求是三条：
- **每台都不一样**：不能所有安装共用一套固定值，那样等于给所有用户打了同一个标签；
- **每个值都像真的**：不用 `box-3f9a` 这类一眼可识别的格式，取值范围要足够大，不能窄到让范围本身成为特征；
- **同一台永远不变**：每次启动都换反而可疑，还会被当成新设备。

旧安装的 env 文件里如果写的是明确的值，保持不变；如果还是旧版本的固定默认值（例如主机名 `debian-desktop`），下次启动时会换成随机生成的值。

`/config/.identity` 只按数据解析，不再作为 Shell 脚本加载。保留原有字段和反斜杠转义；未知字段、缺失或重复字段会使身份初始化报错，原文件保留。`box-check` 检查挂载和权限时不尝试卸载，不执行身份文件；出口检查仍会发起外部请求。

## 5. 权限层

- desktop 不是特权容器，没有挂载 `docker.sock`，也没有直通任何设备。
- 桌面容器里 sudo 不用密码，但即使是 root，也没有 `SYS_ADMIN`、`NET_ADMIN`、`NET_RAW`、`SYS_TIME`、`SYS_PTRACE`、`SYS_MODULE`。所以 root 也卸载不了 DMI 覆盖层，改不了路由和系统时钟。
- 使用定制的 `./desktop/seccomp.json`（基于 Moby 默认规则，仅额外放行 Chromium/Electron 沙箱所需的嵌套命名空间调用，不授予 `CAP_SYS_ADMIN`）。
- 内存上限由 `MEM_LIMIT` 控制（建议设为 Docker 虚拟机内存减 2 GB），`/dev/shm` 为 2 GB。

## 6. 桌面与串流层（Selkies）

- [Selkies](https://github.com/selkies-project) 抓取 `Xvfb :1`，用 x264 编码并通过 WebSocket 送到浏览器。`box-gnome` 在私有 D-Bus 会话中启动 Fedora 的 GNOME Shell。Mutter 运行 Wayland 桌面，X11 程序使用它的 Xwayland。Mutter Devkit 通过 PipeWire 把虚拟显示器送到外层 X 屏幕，Openbox 只负责让这个显示窗口全屏。`box-gnome-display` 为外层窗口恢复 Selkies 的 Xauthority，避免混用内层授权。
- **刷新率与串流帧率是两件事。** 原版 Mutter Devkit 51.2 在这里会协商出 `0 Hz` 的虚拟屏幕，即便 Selkies 目标是 60 fps，应用仍可能几秒不重绘。`desktop/build-display.sh` 从校验过的 GNOME 源码单独构建显示桥，把 PipeWire 的 `maxFramerate` 固定为 60 Hz，保留按需更新。仅显示桥设 `node.driver=false` 和 `GDK_DEBUG=no-vsync`，由 Mutter 驱动刷新，避免外层再次等待。对应源码及构建脚本在镜像的 `/usr/local/share/farhaven/display-source.tar.gz`。
- 这是无 GDM、无 systemd 用户服务的容器会话。终端用 GNOME Console（`kgx`），文件管理器用 Nautilus。网络由独立网关负责，GNOME 设置中的 NetworkManager 面板不能反映代理状态。会话没有系统锁屏功能。`BOX_SCALE=2` 时，`gnome-scale.py` 在虚拟屏幕尺寸变化后向 Mutter 请求临时 2 倍缩放，只对支持该倍率的模式生效。
- `desktop/native-cursor.patch` 将 Mutter 的光标图像和热点交给外层 GTK 窗口，由 Selkies 单独转发给浏览器。仅有光标位置变化的 PipeWire 消息不再重绘整个桌面；悬停高亮、拖动窗口等实际画面变化仍正常编码。
- 画面参数在 `compose.yaml` 中，以 `SELKIES_*` 开头。默认采用 4:2:0 降低大窗口软件编码负载；网页工具栏可以切换全彩 4:4:4，已有浏览器偏好可能覆盖默认值。`BOX_SCALE=2` 时桌面按 2 倍 HiDPI 渲染，适合 Retina 屏。
- **固定像素密度**：Selkies 的网页客户端默认用"浏览器窗口尺寸 × 显示器像素密度"作为远程分辨率。浏览器在 Retina 屏（密度 2）和普通屏（密度 1）之间拖动时，分辨率会在 3024×1820 和 1512×910 之间来回跳；桌面程序的缩放倍率是固定的，所以界面会忽大忽小，分辨率变大后旧窗口也不会跟着变，多出来的区域是黑的。现在的做法是：
  - `40-desktop` 启动时将 `web-fixed` 写入 `SELKIES_WEB_ROOT`，在网页客户端加载前把 `devicePixelRatio` 固定为桌面缩放倍率（`GDK_SCALE`，来自 `BOX_SCALE`）。
  - 结果是窗口无论放在哪块屏上，远程分辨率都一样，界面大小一致；普通屏上画面按 2 倍分辨率渲染再缩小显示。实测：像素密度 1 和 2 的浏览器请求的分辨率相同。
- 端口：Selkies 在容器里监听 3000（HTTP）和 3001（HTTPS），只有 3000 经 `net` 容器发布到宿主机的 `127.0.0.1`。
- 访问地址：网页客户端解码画面要用浏览器的 WebCodecs，它只在"安全上下文"里可用。所以用 HTTP 访问时，只能用 `http://127.0.0.1:3000` 或 `http://localhost:3000`；换成局域网 IP 或其他主机名，页面会提示需要 HTTPS。
- 访问控制沿用底座的默认值：不需要登录（`SELKIES_ENABLE_BASIC_AUTH=false`），允许任意来源（`SELKIES_ALLOWED_ORIGINS=*`），开着命令通道（`SELKIES_COMMAND_ENABLED=true`）。见第 10 节。

### 6.1 实验：GNOME 直采

隔离测试实例可以让第二个 Selkies 进程连接 `wayland-gnome`，经 GNOME 的桌面共享授权取得 PipeWire 视频流和 libei 输入通道。画面从 Mutter 直接进入采集端，绕开外层 X 屏幕的回读；原显示桥仍负责提供虚拟显示器、尺寸和首次授权入口。实验监听仅限容器回环，启动与复测见[测试说明](../tests/README.md#实验从-gnome-直接采集)。

在无 GPU 的测试机上，实际收到的是 `XR24 (memfd)` 内存帧，随后由 x264 软件编码。勾选记住选择后，已验证断开客户端、重启独立采集进程以及重启同一测试桌面容器后都可以恢复画面。授权记录由 GNOME 管理，采集端的恢复凭据保存在测试卷内。新建实例或撤销授权后仍应保留可操作的授权入口。

**动态尺寸限制**：本次使用 Selkies 2.3.0、Mutter Devkit 51.2。在直采运行中，通过外层 X11 将虚拟屏从 1920×1080 改到 2548×1232，GNOME 确认新模式已生效，但原 Portal 流暂停，重连虽显示新尺寸却收不到视频。固定目标尺寸后单独重启测试采集进程，实际收到 2548×1232 关键帧。正式桌面仍使用可随浏览器调整大小的原链路。

**直采与移除显示桥是两个独立选项。** 在 M4 的 10 核 Docker 虚拟机内，用相同的 2548×1232、60 Hz 虚拟屏幕和 GTK 滚动程序做过无串流短测。现有 Devkit 会话约 59 次重绘/秒；用独立临时容器运行 `gnome-shell --headless --virtual-monitor 2548x1232@60` 约 42–46 次/秒。两者启动环境不同，这个结果仅用于筛选实验方向，不代表浏览器帧率，也不能外推到有 GPU 的服务器。因此先保留显示桥，在同一桌面上比较两种采集方式。

**本机采集对照（2026-12-19）**：同一测试桌面，2548×1232、60 Hz、x264 4:2:0、目标 60 fps、CRF 20、静态补帧 CRF 12。每路两轮有效样本，每种状态共 20 次按键。按键延迟为发键到对应压缩帧抵达容器回环接收端的中位数，不含公网和浏览器显示。帧率和 CPU 取两轮均值，CPU 按整个桌面容器、单核 100% 计。

| 采集方式 | 静止按键 | 滚动按键 | 滚动独立帧率 | 滚动 CPU |
|---|---:|---:|---:|---:|
| 外层 X11 | 58.4 ms | 50.1 ms | 约 55 fps | 415% |
| GNOME Portal | 48.5 ms | 44.2 ms | 约 54 fps | 539% |

另有一轮直采虽收到了按键，但在下一次按键前未匹配到第一次色块变化，判为失败，未混入有效样本。直采在这台机器上降低了部分延迟，但 CPU 开销增加约 30%，且有尺寸切换问题。单独将 X11 采集上限提高到 120 fps，确认编码器设置生效后，实测独立画面仍约 56 fps；虚拟屏幕为 60 Hz，保留默认 60 fps。复测方法见[本地对照](../tests/README.md#两条采集链路的本地对照)。

## 7. 输入链路

Selkies 将键鼠事件送给外层 X 屏幕，Mutter Devkit 向 GNOME 转发物理键码。外层 X 的临时 Unicode 映射不会随键码传入 Wayland。构建时 `desktop/gnome-input.cjs` 修改固定版本的网页客户端，让输入法提交的 Unicode 字符改用 GTK 和 Chromium 支持的 `Ctrl+Shift+U` 十六进制序列，普通按键和剪贴板仍用原通道。升级 Selkies 时若找不到唯一匹配的处理逻辑，构建会失败。

GNOME 会话使用 `gtk-im-context-simple`；容器内工作台（终端、对话、文件、Git、预览）由统一 Rust 代理 `/usr/local/bin/goldcage-agent`（`crates/agent`）通过 `docker exec` stdio 驱动，`project --serve` 在宿主机 `ProjectPool` 中按实例复用长连接进程，无需额外开放容器端口。

## 8. 应用层

| 应用 | 安装方式 | 说明 |
|---|---|---|
| Claude 桌面版 | `box-claude-desktop` 验证官方签名、仓库有效期、索引和安装包摘要，仅提取应用文件，不执行 Debian 安装脚本。Fedora 不在官方支持范围内。 | 启动参数 `--password-store=gnome-libsecret`。新实例用独立随机密钥自动解锁 GNOME 钥匙环；密钥文件 `/config/.local/state/desktop-keyring.key` 与钥匙环在同一卷，需一起保护和备份。已有钥匙环保留原设置。 |
| Claude Code | 首次启动时，用官方脚本以普通用户身份装进 `/config/.local` | 装在数据卷里，可以自己更新；从 GNOME 收藏栏用 Console 在 `/workspace/code` 带 `--chrome` 启动 |
| Google Chrome | Google 官方 RPM 源，DNF 校验包签名 | 托管策略强制安装 Claude in Chrome 插件；启动参数 `--password-store=basic` |
| 开发工具 | Fedora RPM：Python 3、pip、uv、Git、Rust、Cargo、rustfmt、Clippy、Node.js、npm、GCC、G++、Make | 系统安装，个人工具路径包含 `~/.local/bin`、`~/.cargo/bin` |
| Zsh | `abc` 的默认 shell；Oh My Zsh 固定版本安装到 `/opt/oh-my-zsh` | 仅在 `~/.zshrc` 不存在时写入模板，默认加载 Git 插件；主题和插件可在 `~/.oh-my-zsh/custom` 扩展 |
| Claude Duet | Chrome `--app` 方式打开 `https://claude.ai/duet` | 只是一个启动器 |

`box-launchers` 以桌面用户身份写入 `/config/.local/share/applications` 和桌面，逐条补齐启动参数。只接管正文摘要匹配的生成文件，或与当前模板完全相同的旧文件；用户编辑过的文件和符号链接会保留。只对与当前模板完全匹配的桌面入口设置信任。Chrome 和 Claude 桌面版保留进程沙箱。没有 `/dev/dri/renderD128` 时，Chrome 通过 `--disable-gpu-compositing` 使用软件页面合成，避免用 SwiftShader 模拟整页 GPU 合成；WebGL 仍由 ANGLE/SwiftShader 提供。

构建、初始化和更新通过 `box-browser-policy` 安装同一份 `desktop/root/usr/local/share/browser/managed_policies.json`。`box-cli` 以普通用户身份安装或更新 CLI。`box-update --quiet` 只关闭常规输出，失败仍有诊断与退出码：1 为 DNF 或桌面应用更新，10/11/12 为 CLI 安装、更新或版本校验，20 为浏览器策略，21 为启动器。`box-check` 无警告返回 0，有警告返回 1。

## 9. 宿主机通道（hostrun，可选）

默认不开启。开启方法见 README 的"可选进阶"一节。

- **建立**：在实例 `.env` 设置 `ALLOW_HOSTRUN_SSH=1` 并重新应用编排。`box-hostrun-setup --host-user <宿主机用户名>` 在容器里生成 SSH 密钥（存在 `/config/.ssh`），用户把公钥加进宿主机的 `~/.ssh/authorized_keys`。再运行一次，`setup-host.sh` 会在宿主机上做这些事：
  - 优先使用现有的 tmux，缺失且有 Homebrew 时尝试安装；
  - 仅保存任务专用的 PATH 到 `~/.config/claude-vm-hostrun/path`。迁移时移除旧 `~/.zshenv` 中标记完整的托管区块，标记缺失一端、重复或逆序时中止并保留原文；
  - 建好任务日志目录；
  - 可选：安装一个登录后启动的 LaunchAgent，让任务能读钥匙串。
- **执行**：`hostrun <命令>` 将共享工作目录换算成 Mac 上的路径，经 SSH 在 `tmux -L vmjobs` 里运行。`-d` 在后台运行；`--attach` 重放并跟踪输出，不能重连标准输入。前台 Ctrl-C 会尝试终止任务。`-t` 直接使用 SSH，缺少 tmux 时普通前台也退回直接执行，两者不支持断线接回。
- **给 Claude 的说明**：同时写入全局 `~/.claude/CLAUDE.md` 和 `claude-vm-hostrun` skill，告诉 Claude 什么时候、怎么用 hostrun。
- **skill 共享**：宿主机的 skill 库挂在 `/skills`，`hostrun --link-skill` 登记清单，`hostrun --sync` 按清单补齐可见的链接与转发工具。同一宿主机用户的清单和任务由多个容器共用。
- **模块边界**：两个命令入口负责参数和流程。`desktop/root/opt/claude-vm-hostrun/scripts/` 下，`paths.py` 负责挂载发现、最长前缀映射与权限修复；`sharing.sh` 管链接和转发命令；`files.sh` 锁定父目录后原子替换配置及清单；`transport.sh` 负责 SSH；`remote.zsh` 在宿主机处理任务互斥、输出和退出码。重跑 setup 会重算自动映射；旧版未区分来源的自定义映射需要重新用 `--map` 指定，新版会单独保存。

## 10. 安全模型与已知限制

远栖减少 Claude 和它打开的网页通过常见途径读取宿主机硬件、网络和地区特征的机会。它**不是**防御恶意代码的沙箱。下面几处边界需要使用者心里有数：

1. **开启 hostrun 后，容器对宿主机有完整的 shell 权限。** 默认的 SSH 密钥没有 `command=` 或 `restrict` 限制。容器里任何程序（包括 Claude，或被网页攻破的浏览器）都能以你的身份在宿主机上执行任意命令，读到真实硬件、文件和网络信息。另外：
   - `box-hostrun-setup` 会把宿主机用户名和硬件配置（CPU 型号、核数、内存）写进 Claude 读取的全局 CLAUDE.md；
   - 映射从容器挂载信息或显式 `--map` 得到，保存在 `/config/.config/claude-vm-hostrun/env`，可能包含宿主机用户名。

   需要更强隔离时，可以不开启 hostrun；或者在 `authorized_keys` 里用 `restrict,command="<白名单脚本>"` 限制这把密钥；并把模板 `desktop/root/opt/claude-vm-hostrun/templates/CLAUDE.md.tmpl` 里的 `{{HOST_USER}}`、`{{HOST_SPEC}}` 去掉。
2. **网页桌面没有登录验证。** 端口只绑定 `127.0.0.1`，局域网连不上，但宿主机上任何程序都能连到 3000 端口，操控桌面并通过命令通道执行命令。宿主机浏览器里打开的网页能不能连过来，取决于浏览器自己的本地网络保护。需要时，可以在 `compose.yaml` 的 `desktop.environment` 里设置 `CUSTOM_USER` / `PASSWORD`，把 `SELKIES_ALLOWED_ORIGINS` 限定为 `http://127.0.0.1:3000`，并设 `SELKIES_COMMAND_ENABLED=false`。
3. **进程沙箱依赖内核支持。** `desktop/seccomp.json` 基于 [Moby 默认策略](https://github.com/moby/profiles/blob/8c7b0d245fcc96dcb12ded02e1c2a976933cda90/seccomp/default.json) 修改（Apache 2.0，见 `desktop/seccomp.LICENSE`），仅增加浏览器所需的用户、PID 和嵌套网络命名空间创建组合。未授予 `SYS_ADMIN`。更新 Docker 时应复核此策略与上游的差异。宿主机禁用非特权用户命名空间时，浏览器可能无法启动；不要用关闭沙箱或特权容器绕过。用户自行编辑的旧快捷方式需要自行移除 `--no-sandbox`。
4. **应用输入支持不同。** GNOME Console 和 Chrome 已用中文样本验证。对不支持十六进制输入序列的应用，可用剪贴板粘贴。
5. **宿主机切换网络时，容器会断网一两分钟。** 插拔网线、换 Wi‑Fi 时，一些代理软件（例如 Karing）会重启自己的代理核心；重启期间，它给容器用的 SOCKS 端口不可用。容器只能走代理（断流保护），所以这段时间完全断网，正在进行的 Claude 请求会失败，需要重发。DNS 乐观缓存能缩短恢复时间，但无法消除这段断网。如果代理软件有"网络变化时重启核心"之类的选项，关掉它最有效。
6. **更新底座需要复测**。`desktop/Dockerfile` 固定了 Fedora 45 镜像摘要。更新摘要时需验证 Selkies、GNOME 虚拟显示器、应用沙箱和输入。DNF 依赖和桌面应用版本取决于构建时的软件源。
7. **不会自动更新。** 启动时不检查镜像。需要在应用菜单点「Update Claude」或运行 `update` 脚本升级 Claude 桌面版和 Chrome。这样的升级装在容器层里，重建容器（例如运行 `rebuild`）后会回到镜像里的版本，要再点一次。
8. **Windows 脚本只管理默认实例**，多开请用命令行。macOS（Apple 芯片）是主要测试平台，Windows 脚本在 Windows 11 上实测过。
9. **仍能识别远程桌面环境。** Docker Desktop 的 `linuxkit` 内核、底座用户名 `abc` 和 `HOME=/config`、Xvfb 和 Selkies 进程、软件 WebGL 以及中文字体都可见。能读取文件系统的程序还可以识别 `box-*`、`hostrun` 等脚本。独立的主机名、machine-id 和硬件身份用于区分实例，不能让容器和真机无法区分。
10. **旧安装的数据卷名还是 `claudebox-home`**，会出现在挂载信息里。想改名需要迁移数据：停止这套 → 新建一个通用名字的卷并把数据复制过去 → 在 env 文件里设置 `DATA_VOLUME` → 启动。`box-check` 会对此报警。

## 11. 启动与运维流程

**容器启动顺序**（linuxserver 的 s6 初始化）：
1. `05-locale-proxy`：锁定时区和语言；
2. `10-identity`：生成或恢复 machine-id 和硬件身份（`/config/.identity`），有 DMI 时写入覆盖层；
3. `30-user-setup`：配置 sudo，首次安装 Claude Code（只在数据卷里还没有时），生成启动器、自启动项和 HiDPI 设置，修正 Chrome 语言；
4. `40-desktop`：配置壁纸与 Selkies 客户端倍率；
5. Selkies 启动 `Xvfb :1`、PipeWire 和 WirePlumber。`startwm.sh` 清理环境后通过 `box-gnome` 解锁钥匙环并启动 GNOME。首次迁移会识别 XFCE 默认主题，保留自定义设置；GNOME 的壁纸和收藏栏通过 GSettings 默认值提供，用户可以自行修改。

启动时不运行 `box-update`，也没有定时升级；升级只由用户触发，见上文第 10 节第 7 条。

**宿主机脚本**（`mac/`、`windows/`）：

| 脚本 | 作用 |
|---|---|
| `start` | 已经在运行就直接打开桌面窗口。否则：首次运行时从模板生成 `.env` 和 `sing-box.json`，并询问代理（本机代理只填端口，局域网代理填 `IP:端口`，填完当场测试能否连通）和数据目录 → 必要时启动 Docker Desktop → 有多套时让你选一套或全部 → 补齐主机名和卷名 → 只有本机还没有镜像时才构建（平时不检查更新）→ 检测 DMI → `docker compose up -d` → 打开浏览器 → 首次成功后在桌面放「FarHaven（远栖）」图标（双击直接用浏览器的独立窗口打开桌面网页；作者自用时不放） |
| `new-instance`（仅 Mac） | 新建一套：生成 `instances/<名字>/` 下的 env 和 sing-box 配置（新端口、随机主机名、独立数据卷、可选不同的代理）→ 启动 |
| `stop` | `docker compose stop`，数据保留；有多套时可以选一套或全部 |
| `update` | 在容器里运行 `box-update`，升级 Claude 桌面版、Claude Code 和 Chrome |
| `check` | 在容器里运行 `box-check` |
| `config` | 设置数据目录后可选择立即应用；复用启动检查，让 Compose 按配置变化更新容器，不预先执行 `down`，不自动迁移文件 |
| `rebuild` | Mac：只读预检 → 保留原镜像 → 构建并验证候选镜像 → 停止桌面 → 备份命名卷 → 切换并检查。Windows：拉取底座镜像并重新构建 → 用新镜像重启，不自动备份或回滚 |

启动就绪需要本项目的 `desktop` 和 `net` 同时运行、`net:3000` 映射到预期回环端口且 HTTP 返回 2xx。等待约 5 分钟后仍未就绪则失败。Windows 遇到其他服务占用端口会中止，不会自动删除冲突容器；拉取或构建失败也不会继续切换。Mac 创建、启动和重建共用 `mac/check-instance.js` 检查合并后的编排，避免只依据模板判断挂载。

Mac 脚本可以在终端里带实例名运行，例如 `mac/start.command work`。启动或停止全部用 `--all`，菜单用 `a`；名字 `all` 只指定单个实例。`mac/rebuild.command --check work` 只解析编排、检查现有容器和存储，不写配置、不打标签、不启动测试容器。

Mac 重建需要已有桌面容器，以 Compose 解析后的 `/config` 来源为准。与旧容器不一致时停止预检，防止备份错误数据卷。宿主机绑定目录不打包；命名卷要求备份磁盘可用空间超过 10 GiB，在桌面停止后只读打包到 `~/goldcage-backups/`，校验通过才发布压缩包。备份失败时尝试重新启动原先运行的桌面。切换失败时使用 `goldcage-recovery:<项目名>` 恢复镜像，再验证容器镜像 ID、桌面响应和用户目录。即使恢复成功，重建本身仍返回失败；恢复不覆盖用户数据。实例可能共用发布标签，故同一目录的重建串行执行。异常断电后如遗留 `.goldcage-rebuild.lock/`，确认没有重建进程再移除空目录。

**数据持久化**：重建会丢失容器可写层的改动。`/config` 可使用外部数据卷或 `DATA_DIR` 指定的独立目录。其他挂载也会保留，但项目占位卷可被 `down -v` 删除。旧版全局占位卷的迁移步骤见 [README](../README.md#一机多开多个账号)。

## 12. 一机多开

同一份 `compose.yaml` 可以起多套，每套是一个独立的 compose 项目：

| | 默认实例 | 其他实例（例如 `work`） |
|---|---|---|
| 配置 | 根目录 `.env`、`proxy/sing-box.json` | `instances/work/.env`、`instances/work/sing-box.json` |
| compose 项目名 | `goldcage` | `goldcage-work` |
| 端口 | `DESKTOP_PORT`，默认 3000 | 从 3100 起自动分配 |
| 数据卷 | `DATA_VOLUME`（旧安装为 `claudebox-home`） | `desktop-work_config` |
| 主机名、硬件身份、machine-id | 各自随机生成 | 各自随机生成 |

- 默认使用同一个 `DESKTOP_IMAGE` 标签。重建只切换选中的实例，其他实例再次创建容器时才会采用新标签。若切换失败，脚本按原容器的镜像 ID 恢复该实例，并尝试把共用标签指回重建前的版本。要独立控制版本，给各个实例分配不同的标签。
- `instances/` 已被 `.gitignore` 排除。
- 每套的 sing-box 配置可以指向宿主机上不同的 SOCKS5 端口。
- 宿主机路径只有显式配置为相同路径时才共享。未配置时每个项目各自创建四个占位卷；升级前已有的全局 `scratch-*` 卷不会被删除或自动导入。`down -v` 可以删除项目的占位卷，不能删除外部 `/config` 卷。
- DMI 覆盖层按需追加 `-f compose.dmi.yaml`，不改写用户的 `compose.override.yaml`。
- 命令行操作某一套时，带上项目名和 env 文件：`docker compose -p goldcage-work --env-file instances/work/.env up -d`。
