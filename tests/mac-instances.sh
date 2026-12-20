#!/bin/bash
# Verify thin mac/ launcher wrappers delegate cleanly to goldcage-server.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

TRACE="$TMP/trace.log"
: > "$TRACE"

mkdir -p "$TMP/bin" "$TMP/home/Desktop"
cat > "$TMP/bin/goldcage-server" <<'EOF'
#!/bin/bash
printf '%s\n' "$*" >> "$TRACE"
case "${1:-}" in
  list)
    printf 'default\thttp://127.0.0.1:3000\tstopped\n'
    printf 'work\thttp://127.0.0.1:3100\tready\n'
    ;;
  env)
    echo 3100
    ;;
esac
EOF
chmod 755 "$TMP/bin/goldcage-server"

cat > "$TMP/bin/docker" <<'EOF'
#!/bin/bash
exit 0
EOF
chmod 755 "$TMP/bin/docker"

cat > "$TMP/bin/open" <<'EOF'
#!/bin/bash
printf 'open %s\n' "$*" >> "$TRACE"
EOF
chmod 755 "$TMP/bin/open"

export TRACE
export PATH="$TMP/bin:$PATH"
export HOME="$TMP/home"
export GOLDCAGE_BIN="$TMP/bin/goldcage-server"

# Test lib.sh helpers
(
  cd "$ROOT"
  . mac/lib.sh
  find_goldcage
  [ "$GOLDCAGE" = "$TMP/bin/goldcage-server" ]
  pick_instance work
  [ "$PICKED" = "work" ]
  ensure_desktop_app 3100
  [ -f "$HOME/Desktop/FarHaven（远栖）.app/Contents/.goldcage-launcher" ]
  [ -x "$HOME/Desktop/FarHaven（远栖）.app/Contents/MacOS/FarHaven" ]
  grep -q '127.0.0.1:3100' "$HOME/Desktop/FarHaven（远栖）.app/Contents/MacOS/FarHaven"
)

# Test start/stop wrappers delegate to goldcage-server
(
  cd "$ROOT"
  NO_BROWSER=1 bash mac/start.command work
  NO_BROWSER=1 bash mac/stop.command work
)
grep -qx 'start work' "$TRACE"
grep -qx 'stop work' "$TRACE"

echo "mac-instances: OK"
