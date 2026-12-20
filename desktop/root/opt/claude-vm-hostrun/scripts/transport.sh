# 只发送脚本和逐项引用的参数，保留 stdin 给前台任务。
remote_command() {
  local encoded arg
  encoded=$(cat "$SCRIPTS/files.sh" "$SCRIPTS/remote.zsh" | base64 | tr -d '\n') || return 1
  REMOTE_CMD="code=\$(printf %s $encoded | base64 --decode) && exec /bin/zsh -fc \"\$code\" hostjob"
  for arg in "$@"; do REMOTE_CMD="$REMOTE_CMD $(q "$arg")"; done
}

# remote <n|i> 动作 参数…   n = 不读本地标准输入；i = 把本地标准输入转给宿主机
remote() {
  local mode=$1; shift
  remote_command "$@" || return 1
  case "$mode" in
    n) ssh -n "$HOST_ALIAS" "$REMOTE_CMD" ;;
    t) ssh -t "$HOST_ALIAS" "$REMOTE_CMD" ;;
    i) ssh -o BatchMode=yes "$HOST_ALIAS" "$REMOTE_CMD" ;;
  esac
}

# 退出码 255 可能是连不上宿主机：确认一下，给出明确的提示
check_unreachable() {
  if ! ssh -n -o BatchMode=yes -o ConnectTimeout=4 "$HOST_ALIAS" true >/dev/null 2>&1; then
    err "连不上宿主机（ssh $HOST_ALIAS 失败）。可能是宿主机睡眠了、关闭了远程登录，或者容器网络变了。"
    err "网络变了的话重新运行 box-hostrun-setup。"
  fi
}

# 用单引号转义参数。不用 printf %q：它不转义 = 开头的词，zsh 会把 == 、=ls 这类参数当成命令路径去展开
q() { local s=$1 sq="'" rp="'\\''"; printf "'%s'" "${s//$sq/$rp}"; }

on_int() {
  trap - INT
  [ -n "$SSH_PID" ] && kill "$SSH_PID" 2>/dev/null
  remote n kill "$name" "$token" >/dev/null 2>&1
  exit 130
}
on_term() {
  trap - TERM HUP
  [ -n "$SSH_PID" ] && kill "$SSH_PID" 2>/dev/null
  err "本地被中断，任务还在宿主机上运行：$name"
  err "接回输出：hostrun --attach $name    结束任务：hostrun --kill $name"
  exit 143
}

run_job() {
  local rc tag name token SSH_PID="" nflag=""
  if [ "$tty" = 1 ]; then
    [ -z "$detach" ] || { err "-t 与 -d 不能同时使用"; return 1; }
    remote t run tty tty "$hdir" "$cmd" "$VM_NAME"
    return $?
  elif [ -n "$detach" ]; then
    remote n run "$detach" bg "$hdir" "$cmd" "$VM_NAME"; rc=$?
  else
    tag=$(printf '%s' "$VM_NAME" | tr -cd 'A-Za-z0-9' | cut -c1-10)
    token="$(date +%s)-$$-$RANDOM"
    name="${HOSTRUN_FG_NAME:-fg-${tag:-box}-$token}"
    valid_name "$name" || return 1
    remote_command run "$name" fg "$hdir" "$cmd" "$VM_NAME" "$token" || return 1
    trap on_int INT
    trap on_term TERM HUP
    # ssh 放到后台再 wait，收到信号时能立刻执行 trap。
    [ "$stdin_mode" = n ] && nflag="-n"
    ssh $nflag "$HOST_ALIAS" "$REMOTE_CMD" <&0 &
    SSH_PID=$!
    wait "$SSH_PID"; rc=$?
    trap - INT TERM HUP
  fi
  [ "$rc" -eq 255 ] && check_unreachable
  return "$rc"
}
