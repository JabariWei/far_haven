#!/bin/bash
# 由 box-hostrun-setup 通过 SSH 调用；也可以在宿主机直接用 bash 运行。
set -euo pipefail
umask 077
if ! declare -F edit_file >/dev/null; then
  . "$(dirname "$0")/files.sh"
fi
log() { printf '[setup-host] %s\n' "$*"; }
die() { log "$*" >&2; exit 1; }
KEYCHAIN=""
while [ $# -gt 0 ]; do
  case "$1:${2:-}" in
    --keychain:on|--keychain:off) KEYCHAIN=$2; shift 2 ;;
    *) die "用法：setup-host.sh [--keychain on|off]" ;;
  esac
done

[[ $HOME == /* && $HOME != / ]] || die "无效 HOME"
CONFIG="$HOME/.config/claude-vm-hostrun"
JOBS="$HOME/.cache/vmjobs"
[[ ! -L $CONFIG && ! -L $JOBS ]] || die "配置或任务目录是符号链接"

# 新安装不创建 .zshenv。迁移时只移除一对顺序正确的旧标记及其内容。
edit_file "$HOME/.zshenv" remove '# >>> claude-vm-hostrun >>>' '# <<< claude-vm-hostrun <<<'
mkdir -p "$CONFIG" "$JOBS"
chmod 700 "$JOBS"

# 只采集 PATH，独立描述符避免把启动脚本的普通输出也存下来。
if ! LOGIN_PATH=$(env -i HOME="$HOME" USER="$(id -un)" LOGNAME="$(id -un)" \
  SHELL=/bin/zsh TERM=dumb CLAUDE_VM_HOSTRUN_SKIP=1 \
  perl -e 'alarm 20; exec @ARGV or die $!' /bin/zsh -lic 'print -ru3 -- "$PATH"' \
  3>&1 </dev/null >/dev/null 2>/dev/null); then
  LOGIN_PATH=""
  log "无法读取登录 PATH，使用常见目录"
fi
[[ $LOGIN_PATH != *[[:cntrl:]]* ]] || die "登录 PATH 包含控制字符"
ENTRIES=""
add_entry() {
  [[ $1 == /* && -d $1 ]] || return 0
  case ":$ENTRIES:" in *":$1:"*) return 0 ;; esac
  ENTRIES="${ENTRIES:+$ENTRIES:}$1"
}
while [ -n "$LOGIN_PATH" ]; do
  add_entry "${LOGIN_PATH%%:*}"
  [[ $LOGIN_PATH == *:* ]] || break
  LOGIN_PATH=${LOGIN_PATH#*:}
done
for d in "$HOME/.local/bin" /opt/homebrew/bin /opt/homebrew/sbin /usr/local/bin \
         "$HOME/.bun/bin" "$HOME/.cargo/bin" "$HOME/go/bin" /usr/bin /bin /usr/sbin /sbin; do
  add_entry "$d"
done
edit_file "$CONFIG/path" write "$ENTRIES"$'\n'
log "已更新 hostrun 专用 PATH：$CONFIG/path"

PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
TMUX_BIN=$(type -P tmux || true)
if [ -z "$TMUX_BIN" ] && command -v brew >/dev/null; then
  log "安装 tmux…"
  HOMEBREW_NO_AUTO_UPDATE=1 brew install tmux
  TMUX_BIN=$(type -P tmux) || die "安装后找不到 tmux"
fi
if [ -n "$TMUX_BIN" ]; then
  version=$("$TMUX_BIN" -V)
  log "tmux：$version"
else
  log "没有 tmux 和 Homebrew，仅支持直接前台执行"
fi

# ---------- 钥匙串：tmux 服务运行在桌面登录会话里 ----------
LABEL=com.claude-vm-hostrun.tmux
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
TCONF="$CONFIG/tmux.conf"
GUI_DOMAIN="gui/$(id -u)"
HOST_KEYCHAIN=0
if [ -n "$KEYCHAIN" ]; then
  [[ ! -L $PLIST && ! -L $TCONF ]] || die "LaunchAgent 配置是符号链接"
  if [ -e "$PLIST" ]; then
    grep -qF "<string>$LABEL</string>" "$PLIST" || die "拒绝覆盖未知 LaunchAgent"
  fi
  if [ -e "$TCONF" ]; then
    grep -q '^# claude-vm-hostrun' "$TCONF" || die "拒绝覆盖未知 tmux 配置"
  fi
fi
agent_running() {
  launchctl print "$GUI_DOMAIN/$LABEL" 2>/dev/null | grep 'state = running' >/dev/null
}
stop_agent() {
  local sessions=""
  if [ -n "$TMUX_BIN" ] && sessions=$("$TMUX_BIN" -L vmjobs ls 2>/dev/null) && [ -n "$sessions" ]; then
    die "有任务运行中，请等任务结束后再切换钥匙串模式"
  fi
  if launchctl print "$GUI_DOMAIN/$LABEL" >/dev/null 2>&1; then
    launchctl bootout "$GUI_DOMAIN/$LABEL"
  fi
}
case "$KEYCHAIN" in
  on)
    if [ -z "$TMUX_BIN" ]; then
      die "没有 tmux，没法启用钥匙串访问"
    elif ! launchctl print "$GUI_DOMAIN" >/dev/null 2>&1; then
      die "没有桌面登录会话，登录桌面后重新运行"
    else
      mkdir -p "$(dirname "$TCONF")" "$HOME/Library/LaunchAgents"
      # exit-empty off：没有任务时 tmux 服务也不退出
      edit_file "$TCONF" write $'# claude-vm-hostrun: tmux -L vmjobs\nset -s exit-empty off\n'
      [[ $TMUX_BIN$TCONF != *['&<>']* ]] || die "LaunchAgent 路径包含 XML 特殊字符"
      NEW=$(cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- claude-vm-hostrun：卸载用 box-hostrun-setup --keychain off -->
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$TMUX_BIN</string><string>-L</string><string>vmjobs</string>
    <string>-f</string><string>$TCONF</string><string>-D</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
EOF
)
      # 内容没变、服务也在运行时什么都不做，避免打断正在跑的任务
      if [ ! -f "$PLIST" ] || ! cmp -s "$PLIST" - <<< "$NEW" || ! agent_running; then
        stop_agent
        edit_file "$PLIST" write "$NEW"$'\n'
        launchctl bootstrap "$GUI_DOMAIN" "$PLIST"
        sleep 1
      fi
      if agent_running; then
        HOST_KEYCHAIN=1
        log "钥匙串：任务用的 tmux 服务运行在桌面登录会话里（LaunchAgent ${LABEL}）"
      else
        die "LaunchAgent 没有运行起来"
      fi
    fi ;;
  off)
    if [ -f "$PLIST" ]; then
      stop_agent
      rm -f "$PLIST" "$TCONF"
      log "钥匙串：已卸载 LaunchAgent $LABEL"
    fi ;;
esac

# ---------- 结果（box-hostrun-setup 会解析这几行）----------
CPU=$(sysctl -n machdep.cpu.brand_string)
NCPU=$(sysctl -n hw.ncpu)
MEM_BYTES=$(sysctl -n hw.memsize)
MEM_GB=$(( MEM_BYTES / 1024 / 1024 / 1024 ))
echo "HOST_HOME=$HOME"
echo "HOST_SPEC=${CPU}，$NCPU 核，$MEM_GB GB 内存"
echo "HOST_HAS_TMUX=$([ -n "$TMUX_BIN" ] && echo 1 || echo 0)"
# 不管这次有没有改动，都报告实际状态
agent_running && HOST_KEYCHAIN=1
echo "HOST_KEYCHAIN=$HOST_KEYCHAIN"
