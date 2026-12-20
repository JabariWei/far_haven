#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
. mac/lib.sh || exit 1
find_goldcage
pick_instance "${1:-}"
"$GOLDCAGE" update "$PICKED" || fail "实例 $PICKED 更新失败"
pause_terminal
