#!/bin/bash
# Verify mac/rebuild.command delegates to `goldcage-server rebuild`.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

TRACE="$TMP/trace.log"
: > "$TRACE"
mkdir -p "$TMP/bin"

cat > "$TMP/bin/goldcage-server" <<'EOF'
#!/bin/bash
printf '%s\n' "$*" >> "$TRACE"
EOF
chmod 755 "$TMP/bin/goldcage-server"

cat > "$TMP/bin/docker" <<'EOF'
#!/bin/bash
exit 0
EOF
chmod 755 "$TMP/bin/docker"

export TRACE
export PATH="$TMP/bin:$PATH"
export GOLDCAGE_BIN="$TMP/bin/goldcage-server"

(
  cd "$ROOT"
  bash mac/rebuild.command --check work </dev/null
)
grep -qx 'rebuild --check work' "$TRACE"
echo "rebuild: OK"
