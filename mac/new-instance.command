#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
. mac/lib.sh || exit 1
find_goldcage
ensure_docker
read -r -p "新实例名称（小写字母/数字/连字符）：" name
read -r -p "上游代理（本机填端口如 7890，局域网填 IP:端口）：" proxy
host=host.docker.internal
socks="$proxy"
case "$proxy" in
  *:*) host="${proxy%:*}"; socks="${proxy##*:}" ;;
esac
"$GOLDCAGE" new "$name" --host "$host" --socks "$socks" --http "$socks" || fail "创建实例失败"
"$GOLDCAGE" start "$name" || fail "启动实例失败"
port="$("$GOLDCAGE" env get "instances/${name}/.env" DESKTOP_PORT 2>/dev/null || echo 3100)"
open_desktop "$port"
