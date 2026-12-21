# FarHaven（远栖）：复用 Fedora Webtop 的 Selkies 运行时，桌面会话由 GNOME Shell 提供。
FROM lscr.io/linuxserver/webtop:fedora-xfce@sha256:820315e2691e0eedf663296e0b07608f92cd162686b3ca458b07174c98220e62 AS tools
ENV TZ=America/Los_Angeles \
    LANG=en_US.UTF-8 \
    LC_ALL=en_US.UTF-8 \
    LANGUAGE=en_US:en \
    SHELL=/bin/zsh

# 开发工具随镜像提供，用户的虚拟环境和缓存留在各自的 /config。
RUN --mount=type=cache,target=/var/cache/libdnf5,sharing=locked \
    set -eu; \
    dnf -y --repo=fedora --repo=updates --setopt=install_weak_deps=False --setopt=max_parallel_downloads=8 install \
      git zsh python3 python3-pip python3-devel python-unversioned-command uv \
      rust cargo rustfmt clippy nodejs npm gcc gcc-c++ make pkgconf-pkg-config openssl-devel \
      curl ca-certificates jq openssh-clients sudo procps-ng hostname gnupg2 bsdtar tar gzip \
      perl-interpreter perl-File-Temp perl-Fcntl perl-IPC-Open3 perl-IO-Socket-IP \
      libsecret gnome-keyring xdg-desktop-portal-gtk desktop-file-utils \
      xmodmap xrandr xwininfo; \
    usermod -s /bin/zsh abc; \
    ln -snf /usr/share/zoneinfo/America/Los_Angeles /etc/localtime; \
    for tool in python pip3 uv uvx git rustc cargo rustfmt cargo-clippy node npm zsh gpgv bsdtar; do command -v "$tool"; done

# 编译容器内统一代理 goldcage-agent（替代原 6 个 Python 脚本）。
FROM tools AS agent-builder
WORKDIR /src
COPY Cargo.lock ./
COPY crates/protocol crates/protocol
COPY crates/agent crates/agent
RUN --mount=type=cache,target=/root/.cargo \
    set -eu; \
    printf '%s\n' \
      '[workspace]' \
      'members = ["crates/protocol", "crates/agent"]' \
      'resolver = "3"' \
      '[workspace.package]' \
      'version = "0.1.0"' \
      'edition = "2024"' \
      'publish = false' \
      '[workspace.dependencies]' \
      'base64 = "0.22"' \
      'httparse = "1.10"' \
      'libc = "0.2"' \
      'percent-encoding = "2.3"' \
      'rand = "0.9"' \
      'serde = { version = "1", features = ["derive"] }' \
      'serde_json = "1"' \
      'tempfile = "3"' \
      'goldcage-protocol = { path = "crates/protocol" }' > Cargo.toml; \
    cargo build --release -p goldcage-agent

# 仅构建显示桥。原版 Devkit 为可变尺寸屏幕协商出 0 Hz，导致 Wayland 应用长时间不重绘。
FROM tools AS display-bridge
RUN --mount=type=cache,target=/var/cache/libdnf5,sharing=locked \
    dnf -y --repo=fedora --repo=updates --setopt=install_weak_deps=False --setopt=max_parallel_downloads=8 install \
      gtk4-devel libadwaita-devel pipewire-devel libdrm-devel libei-devel libxkbcommon-devel glib2-devel libepoxy-devel
WORKDIR /src
RUN set -eu; \
    curl -fsSL --retry 3 https://download.gnome.org/sources/mutter/51/mutter-51.2.tar.xz -o mutter.tar.xz; \
    echo '6dbdcb65e7ee8b7821ca97875347d804ba9207720169eba307a321f025181b3d  mutter.tar.xz' | sha256sum -c -; \
    bsdtar -xf mutter.tar.xz --strip-components=1 mutter-51.2/mdk mutter-51.2/data/dbus-interfaces mutter-51.2/COPYING
COPY desktop/build-display.sh desktop/native-cursor.patch ./
RUN sed -i 's/\r$//' build-display.sh native-cursor.patch && bash build-display.sh

# 只在暂存目录内处理 Windows 换行和执行权限。
FROM tools AS desktop-files
COPY desktop/root/ /src/root/
RUN set -eu; cd /src/root; \
    find custom-cont-init.d usr/local/bin defaults/startwm.sh opt/claude-vm-hostrun \
        -type f \( -path 'custom-cont-init.d/*' -o -path 'usr/local/bin/*' -o -name '*.sh' -o -name '*.zsh' \) \
        -exec perl -pi -e 's/\r$//' {} + -exec chmod 755 {} +; \
    find usr/local/lib usr/local/share opt/claude-vm-hostrun -type f \
        \( -path 'usr/local/*.sh' -o -name '*.py' -o -name zshrc \) \
        -exec perl -pi -e 's/\r$//' {} + -exec chmod 644 {} +

FROM tools
LABEL org.opencontainers.image.title="FarHaven（远栖）" \
      org.opencontainers.image.description="Fedora GNOME 隔离开发桌面" \
      org.opencontainers.image.licenses="PolyForm-Noncommercial-1.0.0"

# Oh My Zsh 在构建时校验并安装，容器启动时无需联网执行安装脚本。
RUN set -eu; \
    curl -fsSL --retry 3 https://codeload.github.com/ohmyzsh/ohmyzsh/tar.gz/00c141115932577ef6b619e18e9238bf3ffdb283 -o /tmp/omz.tar.gz; \
    echo '6a81f128901457a26c0c263e1d913446fe474a8ba63b5d8e3b2c01e1a8df61ff  /tmp/omz.tar.gz' | sha256sum -c -; \
    mkdir -p /opt/oh-my-zsh; \
    tar -xzf /tmp/omz.tar.gz --strip-components=1 --no-same-owner -C /opt/oh-my-zsh; \
    rm /tmp/omz.tar.gz

COPY desktop/google-chrome.repo /etc/yum.repos.d/
RUN --mount=type=cache,target=/var/cache/libdnf5,sharing=locked \
    dnf -y --repo=fedora --repo=updates --repo=google-chrome --setopt=install_weak_deps=False install google-chrome-stable
COPY --from=desktop-files /src/root/usr/local/bin/box-claude-desktop /usr/local/bin/
RUN box-claude-desktop && google-chrome-stable --version

# 用 Mutter 的虚拟显示器连接无 GPU 的串流屏幕，不依赖宿主机的 D-Bus 或登录会话。
RUN --mount=type=cache,target=/var/cache/libdnf5,sharing=locked \
    dnf -y --repo=fedora --repo=updates --setopt=install_weak_deps=False --setopt=max_parallel_downloads=8 install \
      gnome-shell mutter-devkit gnome-control-center gnome-settings-daemon gnome-session \
      nautilus gnome-console gnome-text-editor f45-backgrounds-gnome \
      pipewire wireplumber dbus-daemon openbox xdotool xwd xclip
RUN --mount=type=cache,target=/var/cache/libdnf5,sharing=locked \
    dnf -y --repo=fedora --repo=updates --setopt=install_weak_deps=False install \
      papers loupe gnome-system-monitor gnome-calculator file-roller gnome-characters

# GNOME 网格只展示一套终端、文件、图像和系统工具，保留底座程序以兼容旧配置。
RUN set -eu; cd /usr/share/applications; \
    for app in atril chromium-browser foot footclient foot-server htop kbd-layout-viewer5 \
        org.xfce.mousepad org.xfce.ristretto thunar thunar-settings thunar-bulk-rename xarchiver \
        xfce4-appfinder xfce4-screenshooter xfce4-taskmanager xfce4-terminal xterm; do \
      if [ -f "$app.desktop" ]; then \
        sed -i '/^NoDisplay=/d; /^\[Desktop Entry\]$/a NoDisplay=true' "$app.desktop"; \
      fi; \
    done

# 收紧上游压缩包的组写入权限，使 Zsh 补全在默认安全检查下正常加载。
# 底座的 Chromium 包装器在容器内会禁用沙箱，改用原生程序。
RUN set -eu; \
    chmod -R go-w /opt/oh-my-zsh; \
    ln -sfn /usr/bin/chromium-browser /usr/local/bin/wrapped-chromium; \
    mv -f /usr/bin/exo-open-real /usr/bin/exo-open; \
    rm -f /usr/share/glib-2.0/schemas/selkies-decoration.gschema.override; \
    if [ -d /run/systemd/seats ]; then rmdir /run/systemd/seats; fi; \
    gnome-shell --version; test -x /usr/libexec/mutter-devkit; \
    mkdir /usr/libexec/farhaven; \
    mv /usr/libexec/mutter-devkit /usr/libexec/farhaven/mutter-devkit.fedora; \
    ln -s /usr/local/bin/box-gnome-display /usr/libexec/mutter-devkit

# 预装 4 个 AI CLI 到 /config 之外，避免数据卷挂载覆盖，并确保 abc (uid 1000) 可执行。
RUN set -eu; \
    npm install -g @openai/codex @opencode/cli; \
    install -d -m 755 /opt/farhaven-clis; \
    HOME=/opt/farhaven-clis bash -c 'curl -fsSL --retry 3 https://claude.ai/install.sh | bash'; \
    HOME=/opt/farhaven-clis bash -c 'curl -fsSL --retry 3 https://antigravity.google/cli/install.sh | bash'; \
    for bin in claude agy; do \
      found=""; \
      for cand in \
        "/opt/farhaven-clis/.local/bin/$bin" \
        "/opt/farhaven-clis/.antigravity/bin/$bin" \
        "/opt/farhaven-clis/bin/$bin"; do \
        if [ -x "$cand" ]; then found="$cand"; break; fi; \
      done; \
      if [ -z "$found" ]; then \
        found="$(find /opt/farhaven-clis -maxdepth 5 \( -type f -o -type l \) -name "$bin" -perm /111 2>/dev/null | head -n 1 || true)"; \
      fi; \
      test -n "$found"; \
      ln -sfn "$found" "/usr/local/bin/$bin"; \
    done; \
    chmod -R a+rX /opt/farhaven-clis; \
    for bin in claude codex opencode agy; do \
      resolved="$(command -v "$bin")"; \
      echo "CLI $bin -> $resolved"; \
      su -s /bin/sh abc -c "PATH=/usr/local/bin:/usr/bin:/bin command -v $bin >/dev/null && test -x \"\$(PATH=/usr/local/bin:/usr/bin:/bin command -v $bin)\""; \
    done

# 预装 FiraCode Nerd Font Mono（v3.5.1）并设为终端默认字体。
RUN set -eu; \
    curl -fsSL --retry 5 --connect-timeout 20 --max-time 300 \
      https://github.com/ryanoasis/nerd-fonts/releases/download/v3.5.1/FiraCode.tar.xz -o /tmp/FiraCode.tar.xz; \
    echo '68e3bd6164864b8b514605bc34e3a87ac401c8c48682fcce6478c70263340207  /tmp/FiraCode.tar.xz' | sha256sum -c -; \
    install -d -m 755 /usr/local/share/fonts/FiraCodeNerdFont; \
    bsdtar -xf /tmp/FiraCode.tar.xz -C /usr/local/share/fonts/FiraCodeNerdFont '*.ttf'; \
    chmod 644 /usr/local/share/fonts/FiraCodeNerdFont/*.ttf; \
    rm -f /tmp/FiraCode.tar.xz; \
    fc-cache -fv; \
    fc-list : family | grep -Fqx 'FiraCode Nerd Font Mono'

# 预装 Antigravity 桌面版与 Codex 桌面版（拆分独立层并挂载下载缓存，互不失效）。
COPY --from=desktop-files /src/root/usr/local/bin/box-antigravity-desktop /usr/local/bin/
RUN --mount=type=cache,target=/var/cache/farhaven-downloads,sharing=locked \
    FARHAVEN_DL_CACHE=/var/cache/farhaven-downloads box-antigravity-desktop

COPY --from=desktop-files /src/root/usr/local/bin/box-codex-desktop /usr/local/bin/
RUN --mount=type=cache,target=/var/cache/libdnf5,sharing=locked \
    --mount=type=cache,target=/var/cache/farhaven-downloads,sharing=locked \
    FARHAVEN_DL_CACHE=/var/cache/farhaven-downloads box-codex-desktop

COPY --from=agent-builder /src/target/release/goldcage-agent /usr/local/bin/goldcage-agent
COPY --from=display-bridge /src/mutter-devkit /usr/libexec/farhaven/
COPY --from=display-bridge /src/display-source.tar.gz /usr/local/share/farhaven/
COPY --from=desktop-files /src/root/ /
RUN chmod 755 /usr/local/bin/goldcage-agent && \
    /usr/local/bin/goldcage-agent --help >/dev/null && \
    glib-compile-schemas --strict /usr/share/glib-2.0/schemas && \
    test -s /usr/local/share/notice/farhaven-cloudsea.png && \
    test -f /usr/share/gnome-background-properties/farhaven.xml && \
    perl -MFile::Temp -MFcntl -e 1 && \
    /usr/local/bin/hostrun --help >/dev/null && \
    /usr/local/bin/box-hostrun-setup --help >/dev/null && \
    /usr/local/bin/box-browser-policy >/dev/null && \
    fc-list : family | grep -Fqx 'FiraCode Nerd Font Mono' && \
    test -x /usr/local/bin/antigravity-desktop

# Docker 用镜像目录的属主初始化新的空命名卷；不修改用户映射进来的宿主机目录。
RUN install -d -o 1000 -g 1000 /workspace/code /workspace/Desktop /workspace/Downloads /skills

# 固定像素密度，适配 GNOME 的输入路径。
COPY desktop/gnome-input.cjs /usr/local/lib/
RUN set -eux; \
    cp -a /usr/share/selkies/web /usr/share/selkies/web-fixed; \
    node /usr/local/lib/gnome-input.cjs /usr/share/selkies/web-fixed/selkies-core.js; \
    node --check /usr/share/selkies/web-fixed/selkies-core.js; \
    perl -0pi -e 'BEGIN { local $/; open my $f, "<", "/usr/local/share/notice/dpr-snippet.html" or die; $s = <$f> } s#<head>#<head>$s#' \
        /usr/share/selkies/web-fixed/index.html; \
    grep -q '/\*dpr\*/' /usr/share/selkies/web-fixed/index.html
