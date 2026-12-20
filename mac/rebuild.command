#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
. mac/lib.sh || exit 1
find_goldcage
ensure_docker
"$GOLDCAGE" rebuild "$@" || fail "重建失败"
pause_terminal
