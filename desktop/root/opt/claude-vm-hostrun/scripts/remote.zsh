emulate zsh
[[ $HOME == /* && $HOME != / ]] || exit 2
original_mask=$(umask)
umask 077
config="$HOME/.config/claude-vm-hostrun"
J="$HOME/.cache/vmjobs"
action=$1; name=${2:--}

case $action in
  manifest)
    [[ ! -L $config && ! -L $config/manifest ]] || exit 1
    case $name in
      cat)
        [[ -e $config/manifest ]] || exit 0
        [[ -f $config/manifest ]] || exit 1
        exec cat $config/manifest ;;
      set|del)
        mkdir -p $config && edit_file "$config/manifest" "$name" "${@:3}"
        exit $? ;;
      *) exit 2 ;;
    esac ;;
  refresh)
    # 只在请求的共享目录（或文件的所在目录）内创建临时目录。
    while IFS= read -r d; do
      [[ $d == /* && $d != / && -e $d ]] || { print -u2 "宿主机路径不存在：$d"; exit 1 }
      [[ -d $d ]] || d=${d:h}
      [[ $d != / && $d == ${d:A} ]] || exit 1
      tmp=$(mktemp -d "$d/.hostrun-refresh-XXXXXXXX") || exit 1
      sleep 1
      rmdir "$tmp" || exit 1
    done
    exit 0 ;;
  list-dirs)
    for d in "${@:2}"; do
      [[ -d $d ]] || continue
      print -r -- "D $d"
      for entry in "$d"/*(ND[1,500]); do
        [[ ${entry:t} == .Trash || $entry == *$'\n'* ]] && continue
        [[ -f $entry || -d $entry || -L $entry ]] && print -r -- "N ${entry:t}"
      done
    done
    exit 0 ;;
esac

# 快照是单行数据，绝不 source。只把它传给实际任务和 shim 的命令检查。
task_path=$PATH
if [[ $action == (run|which) && -e $config/path ]]; then
  [[ -f $config/path && ! -L $config/path ]] && IFS= read -r task_path < $config/path || exit 5
  [[ -n $task_path ]] || exit 5
fi
if [[ $action == which ]]; then
  PATH=$task_path
  command -v -- "$name" >/dev/null
  exit $?
fi
path+=(/opt/homebrew/bin /usr/local/bin)
TM=(tmux -L vmjobs -f /dev/null)      # 独立的 tmux 服务，不读用户的 tmux 配置，和用户自己的会话互不影响
EXT='(sh|out|err|log|exit|meta|in|exit.tmp)'
nl=$'\n'

valid_name() { [[ -n $1 && $1 != *[^a-zA-Z0-9_-]* ]] }
valid_name "$name" || exit 2
have_tmux() { command -v tmux >/dev/null 2>&1 }
running() { have_tmux && $TM has-session -t "=$1" 2>/dev/null }
known() { [[ -f $J/$1.meta || -f $J/$1.log || -f $J/$1.out ]] }
meta() { sed -n "s/^$2=//p" $J/$1.meta 2>/dev/null }
job_code() {
  local code=143
  if [[ -f $J/$1.exit ]]; then
    code=$(<$J/$1.exit)
    [[ $code == <0-255> ]] || code=5
  fi
  print -r -- "$code"
}

# 删除一个任务的全部文件。任务名为空或带斜杠时什么都不做，保证只会删到日志目录里的文件
drop_job() {
  valid_name "$1" || return 1
  local files=( "$HOME/.cache/vmjobs/$1".${~EXT}(N) )
  (( $#files )) || return 0
  rm -f -- $files
}

[[ ! -L $J ]] && mkdir -p $J && chmod 700 $J || exit 5
# 同名提交不能排队等前一次短任务完成后再覆盖它；异常退出会由系统释放锁。
claim_name() {
  local guard=$J/.$name.launch
  [[ ! -L $guard ]] && : >> $guard && zmodload zsh/system || exit 5
  zsystem flock -t 0 -f name_fd "$guard" || { print -u2 "正在提交同名任务：$name"; exit 4 }
}

# 启动和清理共享一个短锁，不阻塞其他任务的执行。
lock_jobs() {
  [[ ! -L $J/.lock ]] && : >> $J/.lock &&
    zmodload zsh/system && zsystem flock -t 10 -f lock_fd $J/.lock || exit 5
}

# 钥匙串模式（box-hostrun-setup --keychain on）：tmux 服务由 LaunchAgent 启动。
# 服务没在运行时先让 launchd 把它拉起来，不能从 SSH 直接启动（那样的服务读不到钥匙串）
LA=com.claude-vm-hostrun.tmux
la_installed() { [[ -f $HOME/Library/LaunchAgents/$LA.plist ]] }
la_running() { launchctl print gui/$UID/$LA 2>/dev/null | grep -q 'state = running' }
ensure_server() {
  la_installed || return 0
  la_running && return 0
  if launchctl print gui/$UID >/dev/null 2>&1; then
    launchctl kickstart gui/$UID/$LA >/dev/null 2>&1
    local i
    for i in {1..30}; do la_running && { sleep 0.2; return 0 }; sleep 0.1; done
  fi
  print -u2 "提醒：宿主机现在没有登录桌面，这个任务读不到钥匙串（gh、lark-cli 等会显示未登录）"
}

# 清理：前台任务结束 10 分钟后删除，其余的保留 7 天
prune() {
  local f b
  for f in $J/fg-*.exit(Nmm+10) $J/*.exit(Nm+7); do
    b=${f:t:r}
    valid_name "$b" && ! running "$b" || continue
    drop_job "$b" || return 1
  done
  return 0
}

# 把文件里新增的内容输出到 fd 1 或 2；偏移量记在 OFF 里
typeset -A OFF
emit() {
  local f=$1 fd=$2 sz off=${OFF[$1]:-1}
  [[ -f $f ]] || return 0
  sz=$(wc -c < $f) || return 1
  (( sz >= off )) || return 0
  if (( fd == 2 )); then tail -c +$off $f | head -c $(( sz - off + 1 )) >&2
  else tail -c +$off $f | head -c $(( sz - off + 1 )); fi || return 1
  OFF[$f]=$(( sz + 1 ))
}

# 跟着任务的输出直到它结束；返回任务的退出码，超时返回 124
follow() {
  local n=$1 limit=${2:-0} fin i=0 t0=$SECONDS
  while :; do
    # 先判断是否结束，再输出：这样结束前写入的内容一定能读到
    fin=0; [[ -f $J/$n.exit ]] && fin=1; running $n || fin=1
    emit $J/$n.out 1 && emit $J/$n.err 2 && emit $J/$n.log 1 || return 5
    (( fin )) && break
    (( limit > 0 && SECONDS - t0 >= limit )) && return 124
    if (( i++ < 40 )); then sleep 0.05; else sleep 0.3; fi
  done
  return $(job_code $n)
}

show_tail() {
  local n=$1 lines=$2
  if [[ -f $J/$n.log ]]; then tail -n $lines $J/$n.log
  else
    tail -n $lines $J/$n.out || return 1
    if [[ -s $J/$n.err ]]; then print -- "--- 错误输出 ---"; tail -n $lines $J/$n.err; fi
  fi
}

case $action in
  run)
    mode=$3; cwd=$4; cmd=$5; vm=$6
    [[ $mode == (tty|fg|bg) && $cwd == /* ]] || exit 2
    if [[ $mode == tty ]] || ! have_tmux; then
      # 没有 tmux：前台退回到直接执行（中断后无法接回），后台不可用
      if [[ $mode == bg ]]; then print -u2 "宿主机没有 tmux，后台任务不可用。请先在宿主机安装：brew install tmux"; exit 5; fi
      cd -- $cwd || exit 97
      umask "$original_mask"
      PATH=$task_path
      exec /bin/zsh -fc "$cmd"
    fi
    claim_name
    trap 'rm -f -- "$J/.$name.launch"' EXIT
    ensure_server
    lock_jobs
    if running $name || { known $name && [[ ! -f $J/$name.exit ]] }; then
      print -u2 "同名任务在运行或未正常结束：$name（请先 --ls 核对）"; exit 4
    fi
    prune && drop_job $name || exit 5
    print -rl -- "umask $original_mask" "export PATH=${(q)task_path}" \
      "cd -- ${(q)cwd} || exit 97" "$cmd" > $J/$name.sh || exit 5
    summary=${cmd//$nl/ ; }
    print -rl -- "start=$(date '+%F %T')" "mode=$mode" "token=${7:-}" "vm=$vm" \
      "cwd=$cwd" "cmd=${summary[1,160]}" > $J/$name.meta || exit 5
    # 用位置参数而非拼接命令传路径；退出码完整写入后再发布。
    if [[ $mode == bg ]]; then
      : > $J/$name.log || exit 5
    else
      mkfifo $J/$name.in && : > $J/$name.out && : > $J/$name.err || exit 5
    fi
    $TM new-session -d -s $name /bin/zsh -fc '
      if [[ $2 == bg ]]; then
        /bin/zsh -f "$1.sh" </dev/null >> "$1.log" 2>&1
        rc=$?
        print EXIT=$rc >> "$1.log" || rc=5
      else
        /bin/zsh -f "$1.sh" < "$1.in" > "$1.out" 2> "$1.err"
        rc=$?
      fi
      print $rc > "$1.exit.tmp" && /bin/mv -f "$1.exit.tmp" "$1.exit"
    ' hostjob "$J/$name" "$mode" || { drop_job "$name"; exit 5 }
    zsystem flock -u $lock_fd || exit 5
    if [[ $mode == bg ]]; then
      print -r -- "已在宿主机后台启动：${name}（工作目录 ${cwd}）"
      print -r -- "查看日志：hostrun --log $name    等待结束：hostrun --wait $name"
      exit 0
    fi
    # 前台：标准输入通过命名管道转给任务，输出写到文件，由 follow 转回来
    cat <&0 > $J/$name.in 2>/dev/null &
    catpid=$!
    follow $name 0; rc=$?
    kill $catpid 2>/dev/null
    exit $rc ;;

  attach)
    known $name || { print -u2 "没有这个任务：$name"; exit 1 }
    follow $name ${3:-0}; rc=$?
    (( rc == 124 )) && [[ ! -f $J/$name.exit ]] && print -u2 "任务还在运行：${name}（已等待 ${3} 秒）。再次 --attach 会从头输出；只看最新内容用 --log。"
    exit $rc ;;

  wait)
    known $name || { print -u2 "没有这个任务：$name"; exit 1 }
    limit=${3:-0}; t0=$SECONDS
    while running $name && [[ ! -f $J/$name.exit ]]; do
      if (( limit > 0 && SECONDS - t0 >= limit )); then print -u2 "任务还在运行：${name}（已等待 $limit 秒）"; exit 124; fi
      sleep 1
    done
    show_tail $name 30 || exit 5
    exit $(job_code $name) ;;

  log)
    known $name || { print -u2 "没有这个任务：$name"; exit 1 }
    lines=${3:-100}
    if [[ ${4:-0} == 1 ]]; then
      logs=($J/$name.(log|out|err)(N))
      (( $#logs )) || exit 1
      exec tail -n $lines -f $logs
    fi
    show_tail $name $lines ;;

  kill)
    lock_jobs
    [[ -z $3 || $(meta $name token) == $3 ]] || exit 1
    if known $name && running $name; then
      $TM kill-session -t "=$name" || exit 5
      [[ -f $J/$name.exit ]] || print 143 > $J/$name.exit || exit 5
      print -r -- "已结束：$name"
    else print -u2 "没有在运行的任务：$name"; exit 1; fi ;;

  ls)
    if la_installed; then
      if la_running; then print "任务服务：运行在宿主机桌面登录会话里，任务能读钥匙串"
      else print "任务服务：钥匙串模式已启用，但服务没在运行（宿主机可能没有登录桌面）"; fi
    fi
    print "运行中的任务："
    n=0
    if have_tmux; then
      for s in ${(f)"$($TM ls -F '#{session_name}' 2>/dev/null)"}; do
        n=$(( n + 1 ))
        print -r -- "  $s    开始于 $(meta $s start)    来自 $(meta $s vm)"
        print -r -- "      目录 $(meta $s cwd)"
        print -r -- "      命令 $(meta $s cmd)"
      done
    fi
    (( n )) || print "  （无）"
    print "最近结束的任务："
    n=0; nfg=0
    for f in $J/*.meta(Nom[1,60]); do
      s=${f:t:r}; running $s && continue
      # 前台任务很多，只列最近 3 个；后台任务最多列 10 个
      if [[ $s == fg-* ]]; then (( nfg++ < 3 )) || continue; fi
      (( n++ < 13 )) || break
      if [[ -f $J/$s.exit ]]; then st="退出码 $(job_code $s)"; else st="被结束或中断"; fi
      print -r -- "  $s    $st    命令 $(meta $s cmd)"
    done
    (( n )) || print "  （无）" ;;

  clean)
    lock_jobs
    n=0
    for f in $J/*.meta(N) $J/*.log(N); do
      s=${f:t:r}; valid_name "$s" || continue
      running $s && continue
      [[ -f $J/$s.exit ]] || have_tmux || continue
      [[ -e $f ]] || continue
      drop_job $s || exit 5
      n=$(( n + 1 ))
    done
    print "已清理 $n 个任务的日志" ;;

  *) print -u2 "未知动作：$action"; exit 2 ;;
esac
