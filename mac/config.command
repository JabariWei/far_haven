#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
. mac/lib.sh || exit 1
find_goldcage
pick_instance "${1:-}"
read -r -p "数据目录（留空不改，- 使用内部卷）：" dir
read -r -p "上游代理（留空不改，格式 端口 或 IP:端口）：" proxy
args=("$PICKED")
[ -n "$dir" ] && args+=(--data-dir "$dir")
[ -n "$proxy" ] && args+=(--proxy "$proxy")
"$GOLDCAGE" config "${args[@]}" || fail "更新配置失败"
read -r -p "是否立即重启应用新配置？(y/N)：" yn
if [ "$yn" = y ] || [ "$yn" = Y ]; then
  "$GOLDCAGE" start "$PICKED" || fail "启动失败"
fi
