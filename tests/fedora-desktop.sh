#!/bin/bash
# 在已启动的测试桌面里以 abc 用户执行，无需访问外网。
set -euo pipefail
. /etc/os-release
test "$ID" = fedora
test "$(id -un)" = abc
test "$(getent passwd abc | cut -d: -f7)" = /bin/zsh
test "$SHELL" = /bin/zsh
echo "$PRETTY_NAME"
gnome-shell --version
session=$(pgrep -u abc -x gnome-shell)
while IFS= read -r -d '' field; do
  case "$field" in
    DISPLAY=*|XAUTHORITY=*|DBUS_SESSION_BUS_ADDRESS=*|XDG_CURRENT_DESKTOP=*|XDG_SESSION_TYPE=*|XDG_RUNTIME_DIR=*) export "$field" ;;
  esac
done < "/proc/$session/environ"
test "$XDG_CURRENT_DESKTOP:$XDG_SESSION_TYPE" = GNOME:wayland
test -S "$XDG_RUNTIME_DIR/wayland-gnome"
xprop -name 'Mutter Development Kit' _NET_WM_STATE | grep -q _NET_WM_STATE_FULLSCREEN
read -r width height < <(xdotool getdisplaygeometry)
state=$(gdbus call --session --dest org.gnome.Mutter.DisplayConfig \
  --object-path /org/gnome/Mutter/DisplayConfig --method org.gnome.Mutter.DisplayConfig.GetCurrentState)
[[ "$state" == *"'${width}x${height}@60.000'"* ]] || {
  echo "Expected ${width}x${height} at 60 Hz, got: $state" >&2
  exit 1
}
echo "GNOME virtual monitor: ${width}x${height} @ 60 Hz"
test "$(gdbus call --session --dest org.freedesktop.secrets \
  --object-path /org/freedesktop/secrets/collection/login \
  --method org.freedesktop.DBus.Properties.Get org.freedesktop.Secret.Collection Locked)" = '(<false>,)'
for app in org.gnome.Console org.gnome.Nautilus org.gnome.Settings org.gnome.TextEditor; do
  test -f "/usr/share/applications/$app.desktop"
done
test -x /usr/bin/kgx
grep -q '^Exec=kgx ' "$HOME/.local/share/applications/claude-code.desktop"
work=$(mktemp -d /workspace/code/.farhaven-check.XXXXXX)
test -x /usr/local/bin/goldcage-agent
/usr/local/bin/goldcage-agent --help >/dev/null
trap 'rm -rf "$work"' EXIT
cd "$work"

zsh -ic 'autoload -Uz compaudit; compaudit && [[ -r "$ZSH/oh-my-zsh.sh" ]] && (( $+functions[omz] )) && alias gst >/dev/null'
zsh --version
git --version
git init -q
mkdir src
echo 'fn main() { println!("42"); }' > src/main.rs
git add src/main.rs
git ls-files --error-unmatch src/main.rs
printf '[package]\nname="smoke"\nversion="0.1.0"\nedition="2021"\n' > Cargo.toml
rustc --version
cargo --version
test "$(cargo run --offline --quiet)" = 42
zsh -ic '[[ "$(command -v python)" != /lsiopy/* ]] && python --version && python -m pip --version'
uv --version
uv venv --offline --python /usr/bin/python3 .venv
test "$(.venv/bin/python -c 'import sys; assert sys.prefix != sys.base_prefix; print(6*7)')" = 42
node --version
npm --version
test "$(node -p '6*7')" = 42
zsh -ic 'claude --version'
google-chrome-stable --version
test -x /usr/bin/claude-desktop
test -s /usr/lib/claude-desktop/.version
if grep -q -- '--no-sandbox' "$HOME"/Desktop/*.desktop; then exit 1; fi
echo 'Fedora desktop: OK'
