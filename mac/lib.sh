#!/bin/bash
# FarHaven（远栖）Mac 薄壳公共库：编排、.env、代理与重建逻辑统一由 goldcage-server 提供。
export PATH="$PATH:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin"

pause_terminal() {
  if [ -t 0 ]; then read -r -p "按回车关闭" _; fi
}

fail() {
  echo "错误：$*" >&2
  pause_terminal
  exit 1
}

find_goldcage() {
  if [ -n "${GOLDCAGE_BIN:-}" ] && [ -x "$GOLDCAGE_BIN" ]; then
    GOLDCAGE="$GOLDCAGE_BIN"
    return 0
  fi
  if [ -x "./target/release/goldcage-server" ]; then
    GOLDCAGE="./target/release/goldcage-server"
    return 0
  fi
  if [ -x "./target/debug/goldcage-server" ]; then
    GOLDCAGE="./target/debug/goldcage-server"
    return 0
  fi
  if command -v goldcage-server >/dev/null 2>&1; then
    GOLDCAGE="$(command -v goldcage-server)"
    return 0
  fi
  if command -v cargo >/dev/null 2>&1; then
    echo "正在构建 goldcage-server..."
    cargo build --release --bin goldcage-server || fail "构建 goldcage-server 失败"
    GOLDCAGE="./target/release/goldcage-server"
    return 0
  fi
  fail "未找到 goldcage-server，请先安装 Rust 并运行 cargo build --release --bin goldcage-server"
}

ensure_docker() {
  docker info >/dev/null 2>&1 && return 0
  echo "正在启动 Docker Desktop..."
  open -a Docker >/dev/null 2>&1 || fail "无法启动 Docker Desktop"
  for _ in $(seq 1 60); do
    docker info >/dev/null 2>&1 && return 0
    sleep 2
  done
  fail "等待 Docker Desktop 超时"
}

pick_instance() {
  local allow_all=0 arg=""
  if [ "${1:-}" = "--allow-all" ]; then allow_all=1; shift; fi
  arg="${1:-}"
  if [ -n "$arg" ]; then PICKED="$arg"; return 0; fi
  local list count i=1 choice line
  list="$("$GOLDCAGE" list 2>/dev/null || true)"
  if [ -z "$list" ]; then PICKED=default; return 0; fi
  count="$(printf '%s\n' "$list" | wc -l | tr -d ' ')"
  if [ "$count" -eq 1 ]; then
    PICKED="$(printf '%s\n' "$list" | head -n1 | cut -f1)"
    return 0
  fi
  echo "【选择实例】"
  while IFS= read -r line; do
    printf '  %d) %s\n' "$i" "$line"
    i=$((i + 1))
  done <<< "$list"
  if [ "$allow_all" = 1 ]; then echo "  a) 全部"; fi
  read -r -p "输入序号或名称（默认 1）：" choice
  [ -n "$choice" ] || choice=1
  if [ "$allow_all" = 1 ] && { [ "$choice" = a ] || [ "$choice" = A ]; }; then
    PICKED=--all
    return 0
  fi
  if [[ "$choice" =~ ^[0-9]+$ ]]; then
    PICKED="$(printf '%s\n' "$list" | sed -n "${choice}p" | cut -f1)"
    [ -n "$PICKED" ] || fail "无效序号：$choice"
  else
    PICKED="$choice"
  fi
}

open_desktop() {
  local port="$1" url="http://127.0.0.1:${port}/"
  if [ "${NO_BROWSER:-0}" = 1 ]; then return 0; fi
  if [ -d "/Applications/Google Chrome.app" ]; then
    open -na "Google Chrome" --args "--app=${url}" >/dev/null 2>&1 && return 0
  fi
  open "$url" >/dev/null 2>&1 || true
}

ensure_desktop_app() {
  local port="$1" app="$HOME/Desktop/FarHaven（远栖）.app"
  local marker="$app/Contents/.goldcage-launcher"
  local icon_key=""
  [ "${NO_BROWSER:-0}" = 1 ] && return 0
  [ -L "$app" ] && return 0
  if [ ! -e "$app" ] && [ -f .env ]; then
    local flag
    flag="$("$GOLDCAGE" env get .env DESKTOP_SHORTCUT 2>/dev/null || true)"
    [ "$flag" = 1 ] && return 0
  fi
  if [ -e "$app" ] && [ ! -f "$marker" ]; then return 0; fi
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" || return 1
  : > "$marker"
  if [ -f "docs/assets/farhaven.png" ] && command -v sips >/dev/null 2>&1; then
    if sips -s format icns "docs/assets/farhaven.png" --out "$app/Contents/Resources/FarHaven.icns" >/dev/null 2>&1; then
      icon_key="  <key>CFBundleIconFile</key><string>FarHaven.icns</string>"
    fi
  fi
  cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>FarHaven（远栖）</string>
  <key>CFBundleExecutable</key><string>FarHaven</string>
  <key>CFBundleIdentifier</key><string>local.farhaven.launcher</string>
  <key>CFBundlePackageType</key><string>APPL</string>
${icon_key}
  <key>LSUIElement</key><true/>
</dict></plist>
EOF
  cat > "$app/Contents/MacOS/FarHaven" <<EOF
#!/bin/bash
URL="http://127.0.0.1:${port}/"
if [ -d "/Applications/Google Chrome.app" ]; then
  exec open -na "Google Chrome" --args "--app=\$URL"
fi
exec open "\$URL"
EOF
  chmod 755 "$app/Contents/MacOS/FarHaven"
  if [ -f .env ]; then
    "$GOLDCAGE" env set .env DESKTOP_SHORTCUT 1 >/dev/null 2>&1 || true
  fi
}
