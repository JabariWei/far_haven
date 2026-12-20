#!/usr/bin/env bash
# FarHaven（远栖）显示实验（第二阶段）：在隔离测试容器内另起一条仅容器回环监听的
# Selkies 2.3 Wayland Host capture（GNOME Portal）；原 X11 链路与 Mutter Devkit 保持不动。
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

readonly LISTEN_ADDR=127.0.0.1
readonly LISTEN_PORT=3199
readonly RUNTIME_DIR=/config/.XDG
readonly QA_STATE=/config/.display-lab/portal-qa
readonly WAYLAND_SOCKET_INDEX=9
readonly LIFETIME=300

usage() { printf '用法: %s --qa\n' "${0##*/}" >&2; }
die() { printf '%s: %s\n' "${0##*/}" "$*" >&2; exit 1; }

if [[ $# -eq 1 && ( $1 == -h || $1 == --help ) ]]; then
  usage
  exit 0
fi
[[ $# -eq 1 && $1 == --qa ]] || { usage; exit 2; }

[[ $(id -un) == abc ]] || die '必须以 abc 用户运行'
container=$(hostname)
case "$container" in
  stillbay-wbqa|stillbay-displayqa-?*) ;;
  *) die "仅允许 stillbay-wbqa 或 stillbay-displayqa-... 测试容器，当前为 $container" ;;
esac

[[ -d $RUNTIME_DIR && -S $RUNTIME_DIR/wayland-gnome ]] ||
  die "缺少 $RUNTIME_DIR/wayland-gnome"

mapfile -t shells < <(pgrep -u abc -x gnome-shell || true)
[[ ${#shells[@]} -eq 1 ]] || die "abc 的 gnome-shell 必须恰好一个，实际 ${#shells[@]} 个"
shell_pid=${shells[0]}
[[ -r /proc/$shell_pid/environ ]] || die "无法读取 gnome-shell (pid $shell_pid) 的环境"

# 只按 NUL 分隔精确提取字段，不 eval、不 source。
bus=
while IFS= read -r -d '' field || [[ -n $field ]]; do
  case "$field" in
    DBUS_SESSION_BUS_ADDRESS=*)
      [[ -z $bus ]] || die 'gnome-shell 环境中存在多个 DBUS_SESSION_BUS_ADDRESS'
      bus=${field#DBUS_SESSION_BUS_ADDRESS=}
      ;;
  esac
done < "/proc/$shell_pid/environ"
[[ $bus == unix:* && $bus != *[[:space:]]* ]] ||
  die '未能从 gnome-shell 精确取得有效的 DBUS_SESSION_BUS_ADDRESS'

# 端口被占用时直接退出，不触碰旧服务，也不创建 QA 状态目录。
if (exec 3<>"/dev/tcp/$LISTEN_ADDR/$LISTEN_PORT") 2>/dev/null; then
  die "$LISTEN_ADDR:$LISTEN_PORT 已被占用；不清理、不接管旧服务"
fi

selkies_bin=$(command -v selkies) || die '找不到 selkies'
version=$("$selkies_bin" --version 2>/dev/null || true)
version=${version%%$'\n'*}
[[ $version == "selkies 2.3."* ]] || die "需要 Selkies 2.3（Host capture），当前: ${version:-未知}"
command -v timeout >/dev/null || die '找不到 timeout'

# 仅 QA 自用的持久状态（含 pixelflux/portal-restore-token），重启后继续复用。
umask 077
if [[ -L $QA_STATE || ( -e $QA_STATE && ( ! -d $QA_STATE || ! -O $QA_STATE ) ) ]]; then
  die "拒绝使用不安全的 QA 状态路径: $QA_STATE"
fi
mkdir -p "$QA_STATE"/{home,config,cache,data,run,files,tmp}
chmod 700 "$QA_STATE"

printf 'portal QA: http://%s:%s (%s/wayland-gnome)，上限 %ss，Ctrl-C 退出\n' \
  "$LISTEN_ADDR" "$LISTEN_PORT" "$RUNTIME_DIR" "$LIFETIME"
printf 'portal QA: restore-token 状态保留在 %s/pixelflux/portal-restore-token\n' "$QA_STATE"

child=
cleanup() {
  local rc=$?
  local i p
  trap - EXIT INT TERM HUP
  if [[ -n $child ]]; then
    kill -TERM "$child" 2>/dev/null || true
    for ((i = 0; i < 60; i++)); do
      kill -0 "$child" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "$child" 2>/dev/null; then
      while IFS= read -r p; do
        if [[ -n $p ]]; then kill -KILL "$p" 2>/dev/null || true; fi
      done < <(pgrep -P "$child" 2>/dev/null || true)
      kill -KILL "$child" 2>/dev/null || true
    fi
    wait "$child" 2>/dev/null || true
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

timeout --signal=TERM --kill-after=5 "${LIFETIME}s" \
  env -i \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    HOME="$QA_STATE/home" \
    USER=abc \
    LOGNAME=abc \
    TMPDIR="$QA_STATE/tmp" \
    XDG_RUNTIME_DIR="$RUNTIME_DIR" \
    DBUS_SESSION_BUS_ADDRESS="$bus" \
    WAYLAND_DISPLAY=wayland-gnome \
    XDG_STATE_HOME="$QA_STATE" \
    XDG_CONFIG_HOME="$QA_STATE/config" \
    XDG_CACHE_HOME="$QA_STATE/cache" \
    XDG_DATA_HOME="$QA_STATE/data" \
  "$selkies_bin" \
    --addr "$LISTEN_ADDR" \
    --port "$LISTEN_PORT" \
    --enable-https=false \
    --https-port 0 \
    --enable-basic-auth=false \
    --mode websockets \
    --enable-dual-mode=false \
    --wayland \
    --wayland-host-display wayland-gnome \
    --wayland-socket-index "$WAYLAND_SOCKET_INDEX" \
    --encoder h264enc \
    --video-fullcolor=false \
    --framerate 60-60 \
    --video-crf 20-20 \
    --video-paintover-crf 12-12 \
    --rate-control-mode crf \
    --enable-rate-control=false \
    --video-on-start=true \
    --second-screen=false \
    --enable-resize=false \
    --audio-enabled=false \
    --microphone-enabled=false \
    --gamepad-enabled=false \
    --webcam-enabled=false \
    --audio-on-start=false \
    --microphone-on-start=false \
    --gamepad-on-start=false \
    --webcam-on-start=false \
    --uinput-gamepad=false \
    --webcam-device=false \
    --publish-input-devices=false \
    --enable-clipboard=false \
    --enable-binary-clipboard=false \
    --clipboard-seamless=false \
    --printing-enabled=false \
    --file-transfers none \
    --command-enabled=false \
    --enable-sharing=false \
    --enable-collab=false \
    --enable-shared=false \
    --enable-player2=false \
    --enable-player3=false \
    --enable-player4=false \
    --pelorus=false \
    --enable-webrtc-statistics=false \
    --enable-metrics-http=false \
    --file-manager-path "$QA_STATE/files" \
    --js-socket-path "$QA_STATE/run" \
    --webcam-socket-path "$QA_STATE/run" \
  &
child=$!

rc=0
wait "$child" || rc=$?
child=
exit "$rc"
