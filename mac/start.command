#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
. mac/lib.sh || exit 1
find_goldcage
ensure_docker
if [ ! -f .env ] && [ ! -d instances ]; then
  "$GOLDCAGE" init-default || fail "初始化默认配置失败"
fi
pick_instance --allow-all "${1:-}"
"$GOLDCAGE" start "$PICKED" || fail "启动失败"
if [ "$PICKED" = default ] || [ "$PICKED" = --all ]; then
  port="$("$GOLDCAGE" env get .env DESKTOP_PORT 2>/dev/null || echo 3000)"
  [ -n "$port" ] || port=3000
  open_desktop "$port"
  ensure_desktop_app "$port" || true
else
  port="$("$GOLDCAGE" env get "instances/${PICKED}/.env" DESKTOP_PORT 2>/dev/null || echo 3000)"
  open_desktop "$port"
fi
