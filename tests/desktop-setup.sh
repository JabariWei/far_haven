#!/bin/bash
# 离线集成测试：仅运行重定向到临时根目录的脚本副本，不需要 Docker、root 或网络。
set -euo pipefail
export LC_ALL=C
cd "$(dirname "$0")/.."
T="$(mktemp -d)"
export T
trap 'rm -rf "$T"' EXIT
export TMPDIR="$T/tmp" HOME="$T/config" GDK_SCALE=2
unset DBUS_SESSION_BUS_ADDRESS
# 在隔离的暂存树中运行 Dockerfile 的文件预处理步骤，含子目录和不应修改的文件。
awk '/^RUN set -eu; cd \/src\/root;/ {copy=1; next} copy && /^$/ {exit} copy {print}' desktop/Dockerfile > "$T/prepare"
(
  mkdir "$T/stage"
  cd "$T/stage"
  mkdir -p custom-cont-init.d usr/local/{bin,lib,share} defaults opt/claude-vm-hostrun/scripts
  scripts=(custom-cont-init.d/init usr/local/bin/tool defaults/startwm.sh opt/claude-vm-hostrun/scripts/{setup.sh,remote.zsh})
  for file in "${scripts[@]}" usr/local/lib/shared.sh opt/claude-vm-hostrun/scripts/paths.py; do
    printf 'fixture\r\n' > "$file"
    chmod 600 "$file"
  done
  printf 'asset\r\n' > usr/local/share/asset
  sh -e "$T/prepare"
  for file in "${scripts[@]}"; do test -x "$file"; done
  if grep -q $'\r' "${scripts[@]}" usr/local/lib/shared.sh opt/claude-vm-hostrun/scripts/paths.py; then exit 1; fi
  grep -q $'\r' usr/local/share/asset
)
echo 'OK: 构建暂存树脚本权限与 CRLF'

# 新版 GNOME 默认壁纸与外观选择器资源；历史旧版自启动项 fixture 见文末清理测试。
props=desktop/root/usr/share/gnome-background-properties
schemas=desktop/root/usr/share/glib-2.0/schemas
override="$schemas/zz-farhaven.gschema.override"
wallpaper=desktop/root/usr/local/share/notice/farhaven-cloudsea.png
wallpaper_uri='file:///usr/local/share/notice/farhaven-cloudsea.png'
test -s "$wallpaper"
test ! -e "$props/stillbay.xml"
test ! -e "$schemas/zz-stillbay.gschema.override"
test -f "$props/farhaven.xml"
grep -Fq '<name>FarHaven（远栖）· 午夜云海</name>' "$props/farhaven.xml"
grep -Fq '<filename>/usr/local/share/notice/farhaven-cloudsea.png</filename>' "$props/farhaven.xml"
grep -Fq '<options>zoom</options>' "$props/farhaven.xml"
grep -Fqx "picture-uri='$wallpaper_uri'" "$override"
grep -Fqx "picture-uri-dark='$wallpaper_uri'" "$override"
grep -Fqx "picture-options='zoom'" "$override"
grep -Fq 'COPY --from=desktop-files /src/root/ /' desktop/Dockerfile
grep -Fq 'test -s /usr/local/share/notice/farhaven-cloudsea.png' desktop/Dockerfile
grep -Fq 'glib-compile-schemas --strict /usr/share/glib-2.0/schemas' desktop/Dockerfile
if command -v glib-compile-schemas >/dev/null 2>&1; then
  mkdir -p "$T/schemas"
  cp "$override" "$T/schemas/"
  cat > "$T/schemas/zz-test-fixtures.gschema.xml" <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<schemalist>
  <schema id="org.gnome.shell" path="/org/gnome/shell/">
    <key name="favorite-apps" type="as"><default>[]</default></key>
    <key name="welcome-dialog-last-shown-version" type="s"><default>''</default></key>
  </schema>
  <schema id="org.gnome.desktop.background" path="/org/gnome/desktop/background/">
    <key name="picture-uri" type="s"><default>''</default></key>
    <key name="picture-uri-dark" type="s"><default>''</default></key>
    <key name="picture-options" type="s"><default>'zoom'</default></key>
  </schema>
  <schema id="org.gnome.desktop.session" path="/org/gnome/desktop/session/">
    <key name="idle-delay" type="u"><default>0</default></key>
  </schema>
  <schema id="org.gnome.mutter.devkit" path="/org/gnome/mutter/devkit/">
    <key name="launchers" type="as"><default>[]</default></key>
  </schema>
  <schema id="org.gnome.Settings" path="/org/gnome/Settings/">
    <key name="last-panel" type="s"><default>''</default></key>
  </schema>
  <schema id="org.gnome.desktop.interface" path="/org/gnome/desktop/interface/">
    <key name="enable-animations" type="b"><default>true</default></key>
    <key name="monospace-font-name" type="s"><default>'Adwaita Mono 11'</default></key>
  </schema>
  <schema id="org.gnome.Console" path="/org/gnome/Console/">
    <key name="use-system-font" type="b"><default>true</default></key>
    <key name="custom-font" type="s"><default>''</default></key>
  </schema>
</schemalist>
XML
  glib-compile-schemas --strict "$T/schemas"
fi
echo 'OK: 新版壁纸默认值、外观选项与资源打包'

bin="$T/usr/local/bin"
system="$T/usr/share/applications"
desk="$HOME/Desktop"
apps="$HOME/.local/share/applications"
policy="$T/usr/local/share/browser/managed_policies.json"
mkdir -p "$TMPDIR" "$T/mock" "$bin" "$system" "$desk" "$apps" "$T/usr/local/lib" \
  "$T/etc/sudoers.d" "$T/proc/self" "$T/sys/class/net/lo" "${policy%/*}" "$T/usr/lib/claude-desktop"
cp desktop/root/usr/local/share/browser/managed_policies.json "$policy"
cp -R desktop/root/usr/local/share/shell "$T/usr/local/share/"
echo 1.0 > "$T/usr/lib/claude-desktop/.version"
for f in desktop/root/usr/local/bin/box-{browser-policy,check,cli,launchers,update,codex-desktop,antigravity-desktop} desktop/root/custom-cont-init.d/30-user-setup; do
  bash -n "$f"
  sed -E "s@/(config|etc|proc|sys|run/s6|usr/local|usr/share/applications|usr/lib/claude-desktop)@$T/\\1@g" "$f" > "$bin/${f##*/}"
  if grep -E '(^|[=\"[:space:]])/(config|etc|proc|sys|run/s6|usr/local|usr/share/applications)' "$bin/${f##*/}"; then exit 1; fi
  chmod +x "$bin/${f##*/}"
done
export PATH="$T/mock:$bin:$PATH"
cat > "$T/mock/command" <<'MOCK'
#!/bin/bash
case "${0##*/}" in
  id) echo "${FAKE_UID:-0}" ;;
  sudo) [ "$1 $2" = "-u abc" ] || exit 70; shift 2; FAKE_UID=1000 exec "$@" ;;
  s6-setuidgid) [ "$1" = abc ] || exit 70; shift; FAKE_UID=1000 exec "$@" ;;
  chown)
    case "$*" in
      "-h abc:abc $HOME/.profile"|"-h abc:abc $HOME/.local"|"-h abc:abc $HOME/.local/share"|"-h abc:abc $HOME/.local/share/applications") ;;
      *) echo chown >> "$T/unexpected" ;;
    esac ;;
  umount|su|xfdesktop) echo "$0" >> "$T/unexpected"; exit 1 ;;
  dnf) [[ "$*" == *'upgrade google-chrome-stable' ]] && [ -z "${FAIL_DNF:-}" ] ;;
  box-claude-desktop|box-codex-desktop|box-antigravity-desktop) [ -z "${FAIL_DESKTOP:-}" ] ;;
  curl)
    case "${!#}" in
      https://claude.ai/install.sh)
        [ "$FAKE_UID" = 1000 ] || exit 70
        case "${INSTALL:-ok}" in
          partial) echo 'touch "$T/unexpected"'; exit 22 ;;
          failed) echo 'exit 42' ;;
          missing) echo 'exit 0' ;;
          ok) echo '[ "$HOME" = "$T/config" ] && mkdir -p "$HOME/.local/bin" && cp "$T/claude" "$HOME/.local/bin/claude"' ;;
        esac ;;
      https://ipinfo.io/json) printf '{"ip":"192.0.2.1","country":"%s"}\n' "${REGION:-US}"; exit "${NETWORK_RC:-0}" ;;
      https://myip.ipip.net) echo "当前 IP：${IPIP_ADDR:-192.0.2.1}  来自于：${IPIP_LOC:-测试}" ;;
      https://www.cloudflare.com/cdn-cgi/trace) printf 'ip=%s\nloc=US\n' "${CF_ADDR:-192.0.2.1}" ;;
      *) exit 70 ;;
    esac ;;
  hostname) echo workstation ;;
  ps|pgrep|dmidecode) exit 1 ;;
  gio)
    case "$1" in
      info) echo "metadata::xfce-exe-checksum: $(cat "$T/${4##*/}.sum" 2>/dev/null)" ;;
      set)
        echo "$4" >> "$T/trusted"
        echo "$6" > "$T/${4##*/}.sum" ;;
    esac ;;
  google-chrome-stable|chromium) exit 0 ;;
esac
MOCK
chmod +x "$T/mock/command"
for c in id sudo s6-setuidgid chown umount su xfdesktop dnf curl hostname ps pgrep dmidecode gio google-chrome-stable; do
  ln -s command "$T/mock/$c"
done
ln -sf "$T/mock/command" "$bin/box-claude-desktop"
ln -sf "$T/mock/command" "$bin/box-codex-desktop"
ln -sf "$T/mock/command" "$bin/box-antigravity-desktop"
if ! command -v sha256sum >/dev/null; then
  printf '#!/bin/sh\nexec shasum -a 256 "$@"\n' > "$T/mock/sha256sum"
  chmod +x "$T/mock/sha256sum"
fi
cat > "$T/claude" <<'EOF'
#!/bin/bash
[ "$FAKE_UID" = 1000 ] || exit 70
case "$1" in
  --version) echo 1.0; exit "${VERSION_RC:-0}" ;;
  update) exit "${UPDATE_RC:-0}" ;;
esac
EOF
chmod +x "$T/claude"

run() {
  local expected=$1 rc=0
  shift
  "$@" >"$T/out" 2>"$T/err" || rc=$?
  if [ "$rc" != "$expected" ] || [ -e "$T/unexpected" ]; then
    echo "$* 预期 ${expected}，实际 $rc" >&2
    cat "$T/out" "$T/err" >&2
    if [ -f "$T/unexpected" ]; then cat "$T/unexpected" >&2; fi
    exit 1
  fi
}
init() { bash "$bin/30-user-setup"; }
quiet() { run "$1" box-update --quiet; test ! -s "$T/out"; }

# 初装：即使下载到半截也不能执行，安装失败仍要完成其他配置。
INSTALL=partial run 10 init
cmp desktop/root/usr/local/share/shell/zshrc "$HOME/.zshrc"
echo 'export EDITOR=vim' > "$HOME/.zshrc"
grep -q '安装失败' "$T/err"
test ! -e "$HOME/.config/autostart/trust-desktop-launchers.desktop"
grep -q '^Exec=kgx --working-directory=/workspace/code -- zsh' "$apps/claude-code.desktop"
chrome="$T/etc/opt/chrome/policies/managed"
chromium="$T/etc/chromium/policies/managed"
cmp "$policy" "$chrome/managed_policies.json"
cmp "$policy" "$chromium/managed_policies.json"
INSTALL=failed quiet 10
INSTALL=missing quiet 10
echo '{}' > "$chromium/managed_policies.json"
quiet 0
cmp "$policy" "$chromium/managed_policies.json"
UPDATE_RC=3 run 11 box-update
grep -q '更新失败' "$T/err"
if grep -q 'CLI 已是最新' "$T/out"; then exit 1; fi
UPDATE_RC=3 quiet 11
grep -q '更新失败' "$T/err"
VERSION_RC=5 quiet 12
FAIL_DNF=1 quiet 1
FAIL_DESKTOP=1 quiet 1
echo '{}' > "$policy"
quiet 20
cmp "$chrome/managed_policies.json" "$chromium/managed_policies.json"
cp "$chrome/managed_policies.json" "$policy"
# 测试进程没有容器 root 对 0440 文件的写权限。
chmod u+w "$T/etc/sudoers.d/90-nopasswd"
run 0 init
grep -qx 'export EDITOR=vim' "$HOME/.zshrc"
grep -q 'exec zsh -i' "$desk/claude-code.desktop"
test "$(grep -cF '.local/bin' "$HOME/.profile")" = 1
echo 'OK: 初始化、Zsh 自定义配置、策略复用、CLI 和 DNF 退出码'

cat > "$system/google-chrome.desktop" <<'EOF'
[Desktop Entry]
Exec="/opt/Google Chrome/chrome" --no-sandbox --no-first-run %U
[Desktop Action NewWindow]
Exec=chrome --lang=en-US --password-store=basic --new-window %U
EOF
echo 'Exec=claude --no-sandbox %U' > "$system/claude-desktop.desktop"
echo 'Exec=other' > "$system/unrelated-claude.desktop"
echo 'Exec=personal' > "$desk/personal.desktop"
chmod 644 "$desk/personal.desktop"
echo 'Exec=custom' > "$desk/chromium.desktop"
ln -s personal.desktop "$desk/Claude.desktop"
echo 'Exec=claude' > "$system/Claude.desktop"
mkdir -p "$HOME/.config/xfce4/desktop"
touch "$HOME/.config/xfce4/desktop/icons.screen0.yaml"
run 0 box-launchers
test ! -e "$desk/unrelated-claude.desktop"
test ! -x "$desk/personal.desktop"
test -L "$desk/Claude.desktop"
test -f "$HOME/.config/xfce4/desktop/icons.screen0.yaml"
grep -q custom "$desk/chromium.desktop"
cmp "$apps/google-chrome.desktop" "$desk/google-chrome.desktop"
grep -q '^Exec="/opt/Google Chrome/chrome" .* %U$' "$desk/google-chrome.desktop"
grep -q -- '--password-store=gnome-libsecret' "$desk/claude-desktop.desktop"
if grep -q -- '--no-sandbox' "$desk/google-chrome.desktop" "$desk/claude-desktop.desktop" "$apps/claude-duet.desktop"; then exit 1; fi
for flag in --no-first-run --lang=en-US --password-store=basic --force-device-scale-factor=2; do
  test "$(grep -o -- "$flag" "$desk/google-chrome.desktop" | wc -l)" -eq 2
done
echo 'Exec=custom' >> "$desk/claude-code.desktop"
echo 'Exec=custom' > "$apps/claude-code.desktop"
export DBUS_SESSION_BUS_ADDRESS=test
run 0 box-launchers --trust
grep -qF "$desk/google-chrome.desktop" "$T/trusted"
if grep -Eq 'personal|Claude.desktop|claude-code|chromium|applications/' "$T/trusted"; then exit 1; fi
: > "$T/trusted"
run 0 box-launchers
test ! -s "$T/trusted"
GDK_SCALE=1 run 0 box-launchers
if grep -q -- '--force-device-scale-factor' "$desk/google-chrome.desktop"; then exit 1; fi
grep -q 'Exec=custom' "$desk/claude-code.desktop"
grep -q 'Exec=custom' "$apps/claude-code.desktop"
echo 'OK: 分项补参、用户文件保护、缩放变化、按需信任'

echo 'CapBnd: 0000000000000000' > "$T/proc/self/status"
touch "$T/proc/self/mountinfo" "$T/proc/cpuinfo" "$T/etc/machine-id"
echo 'touch "$T/unexpected"' > "$HOME/.identity"
run 0 box-check
grep -q '0 项警告' "$T/out"
NETWORK_RC=22 run 1 box-check
grep -q '1 项警告' "$T/out"
REGION=CN CF_ADDR=198.51.100.2 run 1 box-check
grep -q '中国大陆出口' "$T/out"
grep -q '出口 IP 不一致' "$T/out"
IPIP_ADDR=192.0.2.2 run 1 box-check
grep -q '出口 IP 不一致' "$T/out"
IPIP_LOC="中国 云南 昆明" run 1 box-check
grep -q '中国大陆出口' "$T/out"
IPIP_LOC="中国 香港" run 0 box-check
grep -q '0 项警告' "$T/out"
echo 'CapBnd: 0000000000200000' > "$T/proc/self/status"
run 1 box-check
grep -q '包含 SYS_ADMIN' "$T/out"
rm "$HOME/.identity"
run 1 box-check
grep -q '2 项警告' "$T/out"
echo 'OK: 自检只读、身份文件不执行、警告与退出码一致'
