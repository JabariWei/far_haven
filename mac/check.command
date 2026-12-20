#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
. mac/lib.sh || exit 1
set -o pipefail
find_goldcage
pick_instance "${1:-}"
echo "############ 实例 $PICKED 容器内信息 ############"
"$GOLDCAGE" check "$PICKED" || fail "实例 $PICKED 自检失败"
echo
echo "############ 真机信息（仅显示在你屏幕上，用于对比） ############"
system_profiler SPHardwareDataType | grep -E "Model Name|Serial Number|Hardware UUID" || fail "无法获取本机硬件信息"
networksetup -listallhardwareports | grep -A2 -E "Wi-Fi|Ethernet" | grep -E "Hardware Port|Ethernet Address" || fail "无法获取本机网络信息"
pause_terminal
