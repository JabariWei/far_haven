<h1 align="center">FarHaven（远栖）</h1>

<p align="center">
  <b>带着 Claude 逃离原生家庭，去远方安家。</b><br>
  每一座岛屿都是一个独立的 Docker 容器，每个 Claude 都拥有自己的世界。<br>
  在浏览器中使用独立的 Fedora 45 GNOME 开发桌面，预装 Claude 桌面版、Claude Code 和 Chrome。<br>
  桌面的互联网流量经宿主机代理；每台安装身份随机；一台电脑可以多开。
</p>

<p align="center">
  <a href="LICENSE"><img alt="许可：PolyForm Noncommercial 1.0.0" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-b03a2e"></a>
  <img alt="宿主机：macOS / Windows" src="https://img.shields.io/badge/host-macOS%20%7C%20Windows-5c1022">
  <img alt="架构：arm64 / amd64" src="https://img.shields.io/badge/arch-arm64%20%7C%20amd64-5c1022">
  <img alt="运行在 Docker Desktop" src="https://img.shields.io/badge/runs%20on-Docker%20Desktop-c9a24a">
</p>

<p align="center">
  <a href="#快速部署">快速开始</a> ·
  <a href="docs/server.md">Linux 服务器与 Web 管理</a> ·
  <a href="docs/architecture.md">技术架构</a> ·
  <a href="#一机多开多个账号">一机多开</a> ·
  <a href="docs/architecture.md#10-安全模型与已知限制">已知限制</a> ·
  <a href="docs/index.html">项目主页</a>
</p>

<img src="docs/assets/farhaven-cloudsea.jpg" alt="FarHaven（远栖）默认壁纸：夜色云海中的浮岛，右侧屋内亮着暖光，橙发少女抱着电脑坐在岛边" width="100%">

<table>
<tr>
<td width="33%" valign="top"><b>开箱即用</b><br>镜像内置 Claude 桌面版和浏览器，首次启动安装 Claude Code，浏览器按托管策略拉取插件。</td>
<td width="33%" valign="top"><b>独立网关</b><br>sing-box 为接管的互联网流量和 DNS 提供代理，内部网段例外见技术架构。</td>
<td width="33%" valign="top"><b>环境统一</b><br>洛杉矶时区、美区英文环境，Chrome 锁定英文；容器里看不到真机的 Wi‑Fi、蓝牙和硬件信息。</td>
</tr>
<tr>
<td valign="top"><b>每台身份随机</b><br>主机名、硬件身份、machine-id 首次启动时随机生成，像真实的商用电脑，之后不再变化。</td>
<td valign="top"><b>一机多开</b><br>每套有独立的端口、数据卷和上游代理，可以各登录一个账号。</td>
<td valign="top"><b>重活交回宿主机</b><br>可选的 hostrun 把编译、转码等重任务交给宿主机执行，发挥真机性能。</td>
</tr>
</table>

> [!NOTE]
> 远栖减少桌面应用和网页通过常见途径读取宿主机硬件、网络和地区特征的机会。它不是防御恶意代码的沙箱。开启 hostrun 后，容器对宿主机有完整的 shell 权限；网页桌面默认不需要登录。部署前请先读 [已知限制](docs/architecture.md#10-安全模型与已知限制)。

## 为什么选择远栖（对比传统虚拟机）

远栖将桌面和代理网关拆成两个容器，由宿主机的 Rust 服务统一管理。

| 维度 | 传统虚拟机方案 | FarHaven（远栖） |
|---|---|---|
| **空间与内存占用** | 动辄占用 30–60 GB 磁盘，且常驻切走大块内存 | 镜像仅 ~5.7 GB，CPU/内存按需动态占用，空闲极低，数据卷 `external: true` 防误删 |
| **算力与硬件性能** | 受限于虚拟化层，编译、渲染、本地工具严重缩水 | 通过内置 `hostrun` + 目录映射（`/workspace/*`、`/skills`），重活直接交给物理机 100% 满血跑 |
| **网络与 DNS** | 依赖手工设代理，易遗漏裸 TCP/UDP/DNS 或分流直连 | 独立 `sing-box` TUN 网关、远端 DoH 和默认拒绝出站的 nftables 防火墙 |
| **环境纯净度** | 容易残留中文输入法、浏览器同步中文、错误时区 | 锁死 `America/Los_Angeles` / `en_US.UTF-8`、无输入法进程、Chrome 策略锁纯英文并禁偏好同步、无真机 DMI/MAC/WiFi/蓝牙、每台独立随机的主机名、硬件身份和 `machine-id` |
| **开箱即用与维护** | 手工装桌面版、CLI、插件，升级繁琐 | `Update Claude` 升级桌面版、CLI、浏览器并刷新插件策略；Claude Duet 提供网页入口 |

## 特性一览

- **Web 工作台**：从管理面板进入运行中的实例。浏览器直接渲染 Zsh 终端和 Claude Code 对话，支持[多会话、工具执行与逐次审批](docs/server.md#管理会话和工具审批)，以及 Markdown、代码高亮、差异、表格和[数据卡片](docs/server.md#对话中的数据卡片)。手机和电脑可以接续同一个终端，使用图形应用时再连接 GNOME。[本地与服务器连接方式](docs/server.md)
- **项目开发**：在[文件、Git 和预览](docs/server.md#文件git-和预览)视图管理 `/workspace/code` 中的项目，编辑文本、查看差异、逐个暂存文件，或查看静态页面和实例内开发服务的快照。
- **Fedora 45 + GNOME 开发环境**
  - 使用 Fedora Workstation 同款 GNOME Shell。默认壁纸为「FarHaven（远栖）· 午夜云海」，明暗模式均使用这张云海浮岛壁纸；仍可在「设置 → 外观」中切换为 Fedora 官方壁纸。点击左上角进入活动概览，从底部收藏栏打开常用应用，或直接输入应用名搜索。
  - 这是容器中的 GNOME 会话。实例启停、网络和资源配置由远栖管理，系统设置中依赖物理设备、登录管理器的选项不适用。
  - 默认终端为 Zsh，预装 Oh My Zsh 和 Git 插件。个人配置在 `~/.zshrc`，已有配置不会被替换。
  - 预装 Python 3、pip、uv、Git、Rust、Cargo、rustfmt、Clippy、Node.js、npm、GCC、G++ 和 Make。
  - 项目放在 `/workspace/code`。持久化主目录为 `/config`，系统软件随镜像更新。跨发行版迁移时建议用项目锁文件重建 Python 虚拟环境和原生依赖。
- **开箱即用的 Claude 全家桶**
  - **Claude Desktop**：从官方签名仓库提取 Linux 应用（`arm64` / `amd64`）。[官方支持范围](https://code.claude.com/docs/en/desktop-linux)暂不含 Fedora。
  - **Claude Code CLI**：原生命令行版，从收藏栏的 `Claude Code` 打开，工作目录为 `/workspace/code`
  - **Claude Duet**：应用菜单里的独立 Web App 入口（`https://claude.ai/duet`）
  - **Google Chrome + 官方 Claude 插件**：通过 Chrome 托管策略（`ExtensionInstallForcelist`）自动预装官方 **Claude in Chrome** 插件（`fcoeoabgfenejglbffodgkkbkcdhcgfn`）并随 Chrome 自动保持最新
  - **一键升级（`Update Claude`）**：从应用菜单或终端 `box-update` 检查升级 Claude Desktop、Claude Code CLI、Chrome 及插件托管策略
- **透明代理与网络边界**
  - 独立 `net` sidecar（`sing-box` TUN）接管桌面外网连接与 DoH DNS，容器内无需暴露明文 `HTTP_PROXY` 环境变量
  - 强制锁死 `/etc/resolv.conf` 走 `tun0` 远端 DoH，防止裸 DNS 泄漏
  - 无 `direct` 兜底出站；本机回环、部分内部网段显式排除在 TUN 之外，宿主机上执行的任务也不经过这个网关
  - `desktop` 容器本身无 `NET_ADMIN` / `SYS_ADMIN` / `SYS_TIME` 权限
- **环境与显示优化**
  - 默认固定美国洛杉矶时区与美区英文环境（`America/Los_Angeles` / `en_US.UTF-8`）
  - 每台安装首次启动时随机生成主机名、硬件身份（厂商、型号、序列号、UUID）和 `machine-id`：取值像真实的商用电脑，存在数据卷里不再变化，不同安装之间互不相同
  - 桌面会话启动前清掉容器配置用的环境变量，桌面里的程序看到的是普通桌面的环境
  - 支持 2x HiDPI（`BOX_SCALE=2`，普通屏可改为 `1`），浏览器在本地移动光标。多线程 x264 默认使用 4:2:0，目标 60 fps；如需更清晰的彩色细字，可在串流工具栏的视频设置中开启全彩（4:4:4）。
- **一机多开**：同一台电脑可以同时运行多套，每套有独立的端口、数据卷（可以各登录一个账号）、主机名、硬件身份和上游代理，见下文"一机多开"

---

## 目录结构

```text
goldcage/
├─ compose.yaml                 容器编排（net 透明代理网关 + desktop 桌面）
├─ compose.dmi.yaml             DMI 硬件信息伪造覆盖层（按需自动启用）
├─ LICENSE                      许可证：PolyForm Noncommercial 1.0.0（禁止商用）
├─ .env.example                 环境变量模板（复制为 .env 使用）
├─ proxy/
│  ├─ sing-box.json.example     sing-box 透明代理配置模板（复制为 sing-box.json）
│  └─ resolv.conf               只读 DNS 配置（配合 tun0 走远端 DoH）
├─ Cargo.toml                 Rust Workspace（crates/protocol、crates/agent、crates/server）
├─ crates/
│  ├─ protocol/               共享协议、路径与消息校验（单一事实源）
│  ├─ agent/                  容器内统一代理 goldcage-agent（PTY / Chat / Files / Git / Preview）
│  └─ server/                 宿主机控制面板与编排 CLI（goldcage-server）
├─ desktop/                   桌面镜像 Dockerfile 与初始化 / 工具脚本
├─ docs/
│  ├─ index.html              项目主页（可用 GitHub Pages 发布）
│  ├─ assets/                 主页和 README 用的壁纸与图标
│  ├─ architecture.md         技术架构、隔离做法与已知限制
│  └─ server.md               Rust 服务与 Web 工作台说明
├─ tests/                     离线与集成回归测试（详见 tests/README.md）
├─ tools/
│  ├─ ws.py                   本地 WebSocket / CDP 测试工具
│  └─ display-lab/            显示链路对比与压测工具
├─ mac/                       macOS 薄壳启动脚本（调用 goldcage-server）
└─ windows/                   Windows 薄壳启动脚本与 .wslconfig 示例
```

---

## 快速部署

**Linux 服务器 / 远程开发**：请先看 [Rust 服务与 Web 管理面板](docs/server.md)。在服务器上启动管理服务，通过 SSH 转发端口，在本地浏览器创建、启停、查看日志和连接 Docker 桌面。下文是原有 macOS / Windows 启动流程。

### 1. 环境要求

- **macOS**（Apple Silicon / Intel）或 **Windows 10/11 64 位**（WSL 2）。主要在 macOS（Apple 芯片）上测试；Windows 脚本已在 Windows 11 + Docker Desktop 4.55（WSL 2）上实测。
- 建议宿主机内存 **16 GB+**，Docker Desktop 默认推荐分配 **10 核 CPU / 8 GB 内存**（容器 `MEM_LIMIT=6g` 留出 2 GB 余量防 OOM；按需动态占用），磁盘剩余 **15 GB+**
- 已安装 **Docker Desktop** 和本机代理软件（Clash / Mihomo / sing-box / Karing 等支持 SOCKS5 的客户端）
- 本机浏览器建议使用 **Chrome** 或 **Edge**

> **拉取镜像提示**：如果宿主机网络无法直连 `lscr.io` / `ghcr.io`，请在 **Docker Desktop → Settings → Resources → Proxies** 中填写本机代理地址后重启 Docker Desktop。

### 2. 配置代理（必做）

> **从旧版升级**：先保存工作，停止旧实例，用新版编排重新构建 `net` 和 `desktop` 并启动两项服务。单独更新管理面板或刷新网页不会更新网关和桌面沙箱。新版网关（`guard-v2`）**默认启用出口校验与断流保护**：检测到上游规则分流、直连或中国大陆出口（`BLOCKED_EGRESS_COUNTRIES`，默认 `CN`）时自动断网；需要固定节点或限定国家时可再配置 `EXPECTED_EGRESS_IPV4` / `ALLOWED_EGRESS_COUNTRIES`，见[升级与断流保护](docs/server.md#5-升级与断流保护)。

复制模板文件并填入宿主机代理的端口。**上游代理必须对桌面流量走海外全局代理**（规则模式会导致部分请求直连中国 IP，网关检测到后会直接断网；如果宿主机想保留规则模式，可在 Clash Verge / Mihomo 中为远栖单独增加一个全局代理组的监听端口）。启动向导默认使用**同时支持 SOCKS5 和 HTTP 的混合端口**。如果代理把两种协议分在两个端口，第 1 步填桌面运行时用的 SOCKS5 端口，第 2 步填构建镜像用的 HTTP 端口。详见[代理协议](docs/architecture.md#代理协议运行时-socks5构建时-http)。

```bash
cp .env.example .env
cp proxy/sing-box.json.example proxy/sing-box.json
```

1. 编辑 `proxy/sing-box.json`，在 `outbounds` 中找到 `tag` 为 `upstream-proxy` 的对象，将 `server_port` 改为宿主机 SOCKS5 代理端口（例如 `7890`）：
   ```json
   "outbounds": [
     {
       "type": "socks",
       "tag": "upstream-proxy",
       "server": "host.docker.internal",
       "server_port": 7890,
       "version": "5"
     }
   ]
   ```
2. 编辑 `.env`，将 `PROXY_URL` 改成 HTTP 代理地址。需要在容器内读写宿主机文件时，再按需配置以下映射：
   ```env
   PROXY_URL=http://host.docker.internal:7890
   # 可选：自定义宿主机目录映射（容器内统一挂载在 /skills 与 /workspace/*）
   SKILLS_DIR=/Users/yourname/.agents/skills
   DESKTOP_DIR=/Users/yourname/Desktop
   DOWNLOADS_DIR=/Users/yourname/Downloads
   CODE_DIR=/Users/yourname/code
   ```

> **macOS 快捷方式**：首次双击 `mac/start.command` 时，脚本自动从模板补齐缺失的配置。代理在本机时只填端口，在局域网另一台电脑上时填 `IP:端口`。测试连通性后，脚本会询问用户数据目录。其他共享目录在 `.env` 中单独设置。
> 若 macOS 15+ 提示无法打开下载的脚本，可在项目目录执行一次：`xattr -dr com.apple.quarantine .`
>
> **Windows 快捷方式**：首次双击 `windows\start.bat` 时，脚本同样会从模板生成配置、询问代理（填法同上）并当场测试，再询问数据目录，并按 Windows 的显示缩放设置 `BOX_SCALE`：200% 及以上用 2，其余用 1。启动完成后，用 Chrome（没有时用 Edge）的独立应用窗口打开桌面并最大化。代理软件请用全局模式：规则模式下国内网站会直连，暴露真实 IP，双击 `windows\check.bat` 可以看到两个出口是否一致。
>
> **桌面图标**：默认实例首次启动成功后，Mac 和 Windows 脚本会尝试创建「FarHaven（远栖）」快捷方式。图标直接打开本地网址，不启动 Docker。脚本只迁移能确认由项目生成的旧快捷方式；同名用户文件和无标记的旧 Mac App 会保留。已手动删除的图标不会自动放回。

### 3. 构建并启动

手动部署时，先在 `.env` 里给 `BOX_HOSTNAME` 填一个像真实电脑的名字（例如 `maya-desktop`，不要用别人也会用的固定值）。双击 `mac/start.command` 会自动生成。

```bash
docker volume create desktop_config   # 数据卷，名字与 .env 的 DATA_VOLUME 一致；仅首次需要
docker compose build
docker compose up -d
```

硬件身份和 machine-id 在容器首次启动时自动生成，不用手动设置。

> 启动脚本按需追加 `-f compose.dmi.yaml`，保留你的 `compose.override.yaml`。手动部署需要这层时用 `docker compose -f compose.yaml -f compose.dmi.yaml up -d`；如还有用户覆盖文件，在两者之间加 `-f compose.override.yaml`。旧版本生成的覆盖文件可在确认没有自定义内容后自行移走。

启动完成后，用 Chrome / Edge 打开：

```text
http://127.0.0.1:3000
```

> 只能用 `127.0.0.1` 或 `localhost` 打开：网页客户端需要浏览器的安全上下文，换成其他地址的 HTTP 会提示需要 HTTPS。
>
> `compose.yaml` 固定了默认项目名 `goldcage`。同一台电脑上不要在另一个目录再启动一份，否则会替换掉正在运行的那套容器。需要多套并存时，用 `mac/new-instance.command` 或下文"一机多开"的方式。

---

## 日常操作入口

| 操作 | 桌面内操作 | Mac 脚本 | Windows 脚本 | 命令行 |
|---|---|---|---|---|
| 启动桌面（已经在运行就直接打开窗口；有多套时会让你选一套或全部） | — | 双击 `mac/start.command`，之后也可以双击桌面图标 | 双击 `windows\start.bat`，之后也可以双击桌面图标 | `docker compose up -d` |
| 停止桌面（同上） | — | 双击 `mac/stop.command` | 双击 `windows\stop.bat` | `docker compose stop` |
| **新建一套（多开）** | — | 双击 `mac/new-instance.command` | — | 见下文"一机多开" |
| **一键升级 Claude 全家桶** | 应用菜单 → **`Update Claude`** | 双击 `mac/update.command` | 双击 `windows\update.bat` | `docker compose exec -u root desktop box-update` |
| 隐私与网络出口自检 | 终端运行 `box-check` | 双击 `mac/check.command` | 双击 `windows\check.bat` | `docker compose exec -u root desktop box-check` |
| 修改 `/config` 数据目录（不会自动迁移旧数据） | — | 双击 `mac/config.command` | 双击 `windows\config.bat` | 编辑 `.env` |
| 更新镜像或底座 | — | 双击 `mac/rebuild.command`（加 `--check` 只预检） | 双击 `windows\rebuild.bat` | `docker compose build --pull` 后 `docker compose up -d` |

Mac 脚本也可以在终端里带实例名运行，例如 `mac/start.command work`、`mac/rebuild.command --check work`。命令行方式操作某一套时，加上项目名和它的 env 文件：`docker compose -p goldcage-work --env-file instances/work/.env <命令>`。

Mac 启动、停止全部实例请用 `mac/start.command --all`、`mac/stop.command --all` 或在菜单选 `a`。`all` 是普通实例名。两个平台都检查本项目的 `net`、`desktop`、端口映射及 HTTP 2xx 响应；等待约 5 分钟仍未就绪会报错。Windows 遇到其他程序占用端口时，请关闭占用方或修改 `DESKTOP_PORT` 后重试。

**Mac 重建前**：先完成一次正常启动。`--check` 检查已解析的挂载、卷或目录、备份空间和现有容器，不构建镜像。正式重建先构建候选镜像，再停桌面、备份 `/config` 命名卷到 `~/goldcage-backups/` 并切换。失败时尝试恢复原镜像并验证桌面，不会解压备份覆盖用户数据。Windows 重建和宿主机目录请自行备份。

---

## 一机多开（多个账号）

同一台电脑可以同时运行多套远栖桌面，每多开一套就是新增一座独立岛屿。默认按实例区分：
- **数据卷**：登录状态、Chrome 资料、Claude Code 各存各的，可以各登录一个账号；
- **端口**：默认实例用 3000，新实例从 3100 起自动分配，浏览器里分别打开；
- **身份**：主机名、硬件身份、machine-id 各自随机生成；
- **上游代理**：每套有自己的 `sing-box.json`，可以指向宿主机上不同的 SOCKS5 端口。

**新建**：双击 `mac/new-instance.command`，输入名字（例如 `work`），再确认这套用哪个代理（本机端口或局域网的 `IP:端口`），它会生成 `instances/work/` 下的配置并启动。新实例沿用默认实例的共享目录、缩放和内存设置，需要不同的值时编辑 `instances/work/.env`。

**从旧版本升级**：未设置共享路径的 `/skills` 和 `/workspace/*` 现在使用各实例自己的占位卷。旧的 `scratch-*` 卷保留在 Docker 中，不会自动复制到新实例。如果曾把文件存在里面，重建前先导出，再按归属放回对应实例。显式填写同一个宿主机路径仍会共享文件。请检查每份 `.env` 只含一个有效 `DATA_DIR` 和 `DATA_VOLUME`，各实例不要共用 `/config`。

例如，先停止仍在写入的实例，在 Docker Desktop 的 Volumes 中查看 `scratch-skills`、`scratch-desktop`、`scratch-downloads`、`scratch-code`。也可在终端只读导出已有的代码卷：

```bash
docker volume inspect scratch-code && docker run --rm -v scratch-code:/src:ro -v "$PWD":/bak alpine tar czf /bak/scratch-code-backup.tar.gz -C /src .
```

把压缩包解到新的空目录，核对文件后，把该目录的绝对路径填入目标实例的 `CODE_DIR`，再启动。其他三个卷对应 `SKILLS_DIR`、`DESKTOP_DIR`、`DOWNLOADS_DIR`。请保留旧卷直到确认迁移完成。

**内存**：每套空闲时约占 1–2 GB，打开 Claude 和 Chrome 后会更多。每多开一套，建议在 Docker Desktop 里多分配 4–6 GB，并按需调低各套 `.env` 里的 `MEM_LIMIT`。

**删除一套**（会永久删除这套的登录状态等数据，先确认不再需要）：
```bash
docker compose -p goldcage-work --env-file instances/work/.env down
docker volume rm desktop-work_config
rm -r instances/work
```

Windows 脚本暂时只管理默认实例，多开请用上面的命令行方式。每个账号都需要遵守 Anthropic 的使用条款。

---

## 首次使用

1. 打开对应的桌面地址，默认保留 **Claude**、**Claude Code** 和 **Google Chrome** 三个快捷方式。**Claude Duet** 和 **Update Claude** 在左上角的 Applications 菜单中。
2. 打开 **Google Chrome**，托管策略会自动拉取安装官方 **Claude in Chrome** 插件，登录后即可使用。
3. 分别登录你的 **Claude Desktop**、**Claude Code** 和 **Claude Duet** 账号。
4. 运行一次自检（`box-check`），确认国内外出口 IP、DNS、时区与语言均符合预期。

---

## 可选进阶：对接宿主机满血性能（`hostrun`）

`hostrun` 默认关闭，宿主机端面向 macOS。仅在需要此功能时，在对应实例 `.env` 设置 `ALLOW_HOSTRUN_SSH=1` 并重新应用编排，为宿主机私网地址的 TCP 22 开例外。启用后，持有该 SSH 密钥的容器程序可用你的 Mac 账号执行命令，使用宿主机的文件、工具和网络。请先了解[权限边界](docs/architecture.md#10-安全模型与已知限制)。

1. 在宿主机开启 SSH（macOS：**系统设置 → 通用 → 共享 → 远程登录**）。
2. 在容器终端运行：
   ```bash
   box-hostrun-setup --host-user alice  # 把 alice 换成你的 Mac 用户名
   ```
   - 首次运行会在容器内生成独立 SSH 密钥并打印公钥；按提示将公钥追加到 Mac 宿主机 `~/.ssh/authorized_keys` 后，重新运行上面的完整命令。脚本配置任务环境、路径映射和 Claude 指引，再根据宿主机清单补齐链接和转发工具。`hostrun --sync` 不会扫描全部目录，也不会删除清单外的链接。
   - **自定义目录映射**：添加挂载后用 `--map 容器路径=宿主机路径` 指定。升级后首次重跑 setup 会重新识别挂载，旧版自定义映射请重新传入。新版会保存手动映射，再次传 `--map` 时用本次列表替换，可重复传入多项。
   - **升级旧版 hostrun**：重新运行 setup，将宿主机 PATH 迁移到任务专用文件。若 `.zshenv`、SSH 配置或 `CLAUDE.md` 的托管标记残缺，先备份并核对标记再重试。`--no-claude-md` 可跳过指引和 skill 写入。
   - 如需读取宿主机钥匙串（如 `gh` / `lark-cli`），加 `--keychain on`。
   - 如只需限制宿主机可执行命令，可在宿主机 `authorized_keys` 对应公钥前加上 `restrict,command="<你的白名单脚本>"`。

---

## 安全与注意事项

- **持久化运行与关键数据防误删**：
  - `net` 与 `desktop` 均已配置 `restart: unless-stopped`，配合 Docker Desktop 开机自启，电脑重启后容器会自动拉起。
  - 数据卷（名字见 `.env` 的 `DATA_VOLUME`，含所有登录态、Chrome 资料、Claude Code、SSH 密钥、身份文件）已在 `compose.yaml` 设为 `external: true`，即使误执行 `docker compose down -v` **也不会删除该卷**。旧版本安装没有设置 `DATA_VOLUME` 时，沿用原来的 `claudebox-home`。
  - 手动备份前先停止桌面，将下方 `desktop_config` 换成实际卷名。若配置了 `DATA_DIR`，请直接备份该目录。
    ```bash
    docker volume inspect desktop_config && docker run --rm -v desktop_config:/src:ro -v "$PWD":/bak alpine tar czf /bak/desktop_config-backup.tar.gz -C /src .
    ```
- **代理中断**：网关在启动 TUN 前启用默认拒绝出站的防火墙。上游掉线时桌面仍可用于本地任务；恢复后新请求走原代理，已中断的请求可能需要重试。上游代理自身的分流、宿主机执行的命令和镜像构建不受该防火墙控制。
- **切换网络时会短暂断网**：插拔网线、换 Wi‑Fi 时，部分代理软件（例如 Karing）会重启代理核心，容器会因此断网一两分钟，正在进行的 Claude 请求需要重发。网关已开启 DNS 乐观缓存，能让代理恢复后立即连通。修改 `proxy/sing-box.json` 后，用 `docker kill -s HUP goldcage-net-1` 热加载，不要重启 `net` 容器（会把桌面一起断网）。详见 [docs/architecture.md](docs/architecture.md)。
- **Skill 映射与创建规范**：
  - 宿主机 skill 库通过 `SKILLS_DIR` 读写挂载到容器 `/skills`，由 `hostrun --sync` 在 `~/.claude/skills/` 内自动建符号链接；**不要直接覆盖挂载 `/config/.claude/skills/`**（会覆盖内置 `claude-vm-hostrun` skill）。
  - 要与宿主机共享 skill，先配置 `SKILLS_DIR`。将 skill 放入 `/skills/<名字>/`，再执行 `hostrun --link-skill <名字>`。没有配置映射时，`/skills` 只是实例自己的占位卷。
- **Claude Code「本地」模式入口**：
  - 需使用 **`Claude`** 桌面应用里的 Code 标签页，或 **`Claude Code`** 终端；在 Chrome 网页版打开 `claude.ai/code` 会提示「本地（仅限桌面应用）」。
- **Chrome 纯英文环境与开机免弹窗**：
  - 已通过托管策略锁死 `en-US`、`ForcedLanguages: ["en-US", "en"]` 并禁用 Google `preferences` 偏好同步（防止登录 Google 账号后同步回中文）；同时已启用 `--password-store=basic` 避免刚开机弹出 GNOME Keyring 解锁授权框。
- **输入与剪贴板**：GNOME 使用 Wayland 会话，中文输入经 `desktop/gnome-input.cjs` 转换为 `Ctrl+Shift+U` 十六进制序列送入 `gtk-im-context-simple`。
- **内存分配说明**：
  - Docker Desktop 与容器 `MEM_LIMIT` 均为**按需动态分配**（启动时仅占几十 MB～1-2 GB，不会直接吃满）。建议 Docker Desktop 虚拟机内存设 **8 GB**、`.env` 里 `MEM_LIMIT=6g`（留 2 GB 余量防虚拟机 OOM）；彻底退出 Docker Desktop 后内存会 100% 归还宿主机。
- **macOS `Cmd+W` 快捷键说明**：
  - macOS 原生菜单栏会优先拦截普通浏览器的 `Cmd+W`。可以在 Chrome 菜单 →「投射、保存和分享」→「将页面作为应用安装…」，将桌面命名为 **`FarHaven（远栖）`**。网页标题取自 `.env` 的 `UI_TITLE`，默认为 `Desktop`。然后在 **系统设置 → 键盘 → 键盘快捷键 → App 快捷键** 中，单独给这个 App 把 `关闭窗口`（英文 `Close Window`）改绑为其他组合键（如 `⌃⌥⌘W`）；或在窗口模式下直接使用 **`Ctrl+W`**。
- **多块显示器**：浏览器窗口在 Retina 屏和普通屏之间拖动时，桌面的分辨率和界面大小保持不变。网页客户端把像素密度固定为 `BOX_SCALE`，普通屏上的画面是按 2 倍分辨率渲染后缩小显示，更清晰。
- **时区与地区**：默认锁定 `America/Los_Angeles` / `en_US.UTF-8`；若使用其他地区代理节点，可按需调整 `compose.yaml`、`desktop/Dockerfile` 与 `desktop/root/custom-cont-init.d/05-locale-proxy`。
- **容器限制**：
  - Claude Desktop 的 **Cowork**（需 KVM 嵌套虚拟化）在 Docker 容器内不可用，建议直接用桌面里的 **Claude Code** 替代。
  - Docker Desktop for Mac 无物理 GPU 直通，重度编译或视频硬件转码可通过 `hostrun` 交给物理宿主机执行。
  - 仅绑定 `127.0.0.1:3000`；如需额外开启网页登录密码，可在 `compose.yaml` 的 `desktop.environment` 中添加 `CUSTOM_USER` 和 `PASSWORD`。

---

## 许可证

本项目自己的代码、脚本、配置和文档，按 **[PolyForm Noncommercial License 1.0.0](LICENSE)** 授权（SPDX：`PolyForm-Noncommercial-1.0.0`）。这是"源码公开、禁止商用"的许可证，不属于 OSI 定义的开源许可证。

**允许（免费）：**
- 个人使用：个人学习、研究、实验、测试、爱好项目、私人娱乐，前提是没有预期的商业用途；
- 非营利机构使用：慈善组织、教育机构、公共研究机构、公共安全或卫生机构、环保组织、政府机构；
- 在上述用途范围内复制、修改、二次分发，但必须附上许可证全文（或其网址），并保留 LICENSE 开头以 `Required Notice:` 开头的版权声明行。

**不允许：**
- 任何商业用途。例如：公司或个人用它开展业务、拿它做付费服务或付费产品、把它或修改版出售或打包出售。公司内部用于业务也算商业用途。

商业用途需另行取得授权。具体条款以 [LICENSE](LICENSE) 原文为准。

### 形象素材

FarHaven（远栖）的云海壁纸和应用图标见 [docs/assets](docs/assets/)。

### 第三方软件

构建镜像时，会从各自的官方来源下载并安装下列软件。它们各自遵循自己的许可证或服务条款，不受本项目许可证约束，也不因本项目而获得额外授权：
- LinuxServer.io 的 `webtop` 底座镜像、Selkies、GNOME、Mutter、Openbox 和其他 Fedora 软件包；
- Oh My Zsh 及各开发工具；
- `ghcr.io/sagernet/sing-box`；
- Claude 桌面版、Claude Code（Anthropic）和 Claude in Chrome 插件；
- Google Chrome；
- 容器内统一代理 `goldcage-agent`（Rust 编译）。

使用 Claude 和 Chrome 时，需要遵守 Anthropic 和 Google 各自的服务条款。
