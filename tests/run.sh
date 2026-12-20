#!/bin/bash
# 从任意目录运行。缺少平台或可选工具时明确列出跳过的套件。
set -eu
cd "$(dirname "$0")/.."
run() { printf '\n== %s ==\n' "$*"; "$@"; }
run bash tests/identity.sh
run python3 -B tests/egress.py
run bash tests/desktop-setup.sh
if [ "$(uname)" = Darwin ]; then
  run /bin/bash tests/mac-instances.sh
  run /bin/bash tests/rebuild.sh
  run /bin/bash tests/hostrun-offline.sh
else
  echo 'SKIP: mac-instances、rebuild 和 hostrun 需要 macOS'
fi
if [ -n "${COMPOSE_BIN:-}" ] || docker compose version >/dev/null 2>&1; then
  run bash tests/compose.sh
else
  echo 'SKIP: 未找到 docker compose，可指定 COMPOSE_BIN'
fi
if command -v "${PWSH_BIN:-pwsh}" >/dev/null; then
  run "${PWSH_BIN:-pwsh}" -NoProfile -NonInteractive -File tests/windows-launcher.ps1
else
  echo 'SKIP: 未找到 pwsh，可指定 PWSH_BIN'
fi
