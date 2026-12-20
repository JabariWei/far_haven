#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
. mac/lib.sh || exit 1
find_goldcage
pick_instance --allow-all "${1:-}"
"$GOLDCAGE" stop "$PICKED" || fail "停止失败"
