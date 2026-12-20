# ---------- 转发命令（shim）----------
SHIM_MARK="# claude-vm-hostrun shim"
exec_mode=0
is_shim() { [ -f "$1" ] && [ ! -L "$1" ] && [ "$(sed -n '2p' "$1" 2>/dev/null)" = "$SHIM_MARK" ]; }
valid_tool() {
  case "$1" in ""|.*|-*|*[!A-Za-z0-9._+-]*) err "无效的命令或 skill 名：$1"; return 1 ;; esac
}

# 转发命令的参数：指向共享目录的绝对路径换成宿主机路径（包括 --选项=路径 的写法），其余原样。
# 指向容器本地文件的参数宿主机看不到，给出提醒。
host_arg() {
  local a=$1 k v hp
  HOST_ARG=$a
  case "$a" in
    /*)
      if hp=$(map_prefix "$a"); then HOST_ARG=$hp; return 0; fi
      warn_local "$a" ;;
    -*=/*)
      k=${a%%=*}; v=${a#*=}
      if hp=$(map_prefix "$v"); then HOST_ARG="$k=$hp"; return 0; fi
      warn_local "$v" ;;
  esac
}
warn_local() {
  case "$1" in
    "$HOME"/*|/tmp/*|/private/tmp/*|/var/folders/*|/private/var/folders/*)
      [ -e "$1" ] && err "提醒：$1 是容器本地的文件，宿主机看不到。先把它放到共享目录里。" ;;
  esac
  return 0
}

# 建一个转发命令。返回 0 成功，1 失败
make_shim() {
  local n=$1 target found body
  valid_tool "$n" || return 1
  target="$SHIM_DIR/$n"
  mkdir -p "$SHIM_DIR" || return 1
  if [ -L "$target" ] || { [ -e "$target" ] && ! is_shim "$target"; }; then
    err "$target 已经存在，而且不是转发命令，没有覆盖它"; return 1
  fi
  if ! remote n which "$n"; then
    err "无法确认宿主机上的命令 ${n}（刚安装的话重新运行 box-hostrun-setup 刷新 PATH）"; return 1
  fi
  body=$(printf '%s\n' '#!/bin/bash' "$SHIM_MARK" \
    "# $n 装在宿主机上，这里只负责转发。删除：hostrun --unshim $n" \
    "exec \"\$HOME/.local/bin/hostrun\" --exec $(q "$n") \"\$@\"") || return 1
  edit_file "$target" write "$body"$'\n' 0700 || return 1
  found=$(PATH="$USER_PATH" command -v "$n" 2>/dev/null)
  if [ -n "$found" ] && [ "$found" != "$target" ]; then
    err "注意：容器里还有另一个 ${n}（${found}）排在前面，转发命令暂时不会生效。卸载容器里的那一份后才会用到宿主机的"
  fi
  return 0
}

# ---------- skill 链接 ----------
# skill 的文件放在宿主机上（默认的库是 ~/.agents/skills，Claude、Codex 等都从那里链接），
# 容器的 ~/.claude/skills/ 里只放指向它的符号链接。
# 参数是名字（到宿主机的 skill 库里找）或 skill 目录的路径。
# 结果放在 LINK_NAME、LINK_HOST；返回 0 新建了链接，3 已经链接过，1 失败
LINK_NAME=""; LINK_HOST=""
link_skill() {
  local arg=$1 base src dest
  LINK_NAME=""; LINK_HOST=""
  case "$arg" in
    */*)
      LINK_HOST=$(to_host "$arg") || { err "宿主机看不到这个路径：$arg"; return 1; }
      LINK_NAME=$(basename "$LINK_HOST") ;;
    *)
      valid_tool "$arg" || return 1
      LINK_NAME=$arg
      for base in "$HOST_HOME/.agents/skills" "$HOST_HOME/.claude/skills"; do
        if src=$(to_vm "$base/$arg") && [ -f "$src/SKILL.md" ]; then LINK_HOST="$base/$arg"; break; fi
      done
      if [ -z "$LINK_HOST" ] && [ -f "/skills/$arg/SKILL.md" ]; then
        LINK_HOST=$(map_prefix "/skills/$arg") || return 1
      fi
      if [ -z "$LINK_HOST" ]; then
        err "宿主机的 skill 库里没有 ${arg}（找过 ~/.agents/skills 和 ~/.claude/skills；目录里要有 SKILL.md，并且要共享进容器）"
        return 1
      fi ;;
  esac
  valid_tool "$LINK_NAME" || return 1
  src=$(to_vm "$LINK_HOST") || { err "${LINK_HOST} 没有共享进容器，没法链接"; return 1; }
  [ -f "$src/SKILL.md" ] || { err "这不是一个 skill 目录（没有 SKILL.md）：$src"; return 1; }
  map_prefix "$src/SKILL.md" >/dev/null || { err "skill 指向共享目录外：$src"; return 1; }
  dest="$HOME/.claude/skills/$LINK_NAME"
  if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$src" ]; then return 3; fi
  if [ -e "$dest" ] || [ -L "$dest" ]; then err "容器里已经有 ${dest}，没有覆盖它"; return 1; fi
  mkdir -p "$HOME/.claude/skills" && ln -s "$src" "$dest"
}

# 清单由宿主机在锁内更新。失败时保留本地链接，便于重试。
manifest_cat() { remote n manifest cat; }
manifest_set() {
  remote n manifest set "$@" || { err "写入宿主机清单失败：$2"; return 1; }
}
unlink_entry() {
  local kind=$1 n=$2 target="" entries
  valid_tool "$n" || return 1
  if [ "$kind" = skill ]; then
    if [ -L "$HOME/.claude/skills/$n" ]; then
      target="$HOME/.claude/skills/$n"
      map_prefix "$(readlink "$target")" >/dev/null || { err "不是共享目录的链接：$n"; return 1; }
    fi
  elif is_shim "$SHIM_DIR/$n"; then
    target="$SHIM_DIR/$n"
  fi
  if [ -z "$target" ]; then
    entries=$(manifest_cat) || return 1
    awk -v k="$kind" -v n="$n" '$1==k && $2==n {found=1} END {exit !found}' <<< "$entries" ||
      { err "清单中没有 $kind $n"; return 1; }
  fi
  remote n manifest del "$kind" "$n" || { err "更新宿主机清单失败：$n"; return 1; }
  [ -z "$target" ] || rm -- "$target" || return 1
  echo "已移除 $kind $n"
}

# 核对宿主机的目录列表，尝试刷新共享缓存。
# 返回 0 一切正常或已修好；1 修不好；2 连不上宿主机；3 共享目录本身没挂上
HEAL_STATE="$HOME/.cache/claude-vm-hostrun"
heal() {
  local quiet=${1:-0} hostdirs="" rel i m l t hp list line cur vmdir name n_missing
  local dirs=()
  local missing="" parents="" still tries skip="$HEAL_STATE/heal-skip"
  # 共享根目录本身看不到：不是缓存问题（没挂载，或这个进程没有访问权限），这里修不了
  if [ -n "$SHARE_ROOT" ] && ! ls "$SHARE_ROOT" >/dev/null 2>&1; then
    [ "$quiet" = 1 ] || err "共享目录 $SHARE_ROOT 读不到（没挂上？）"
    return 3
  fi
  # 要核对的宿主机目录：主目录下几个常用位置、额外的共享根目录、链接进来的 skill 所在的目录
  if [ -n "$SHARE_ROOT" ]; then
    for rel in ${HOSTRUN_HEAL_DIRS:-. code Desktop Documents .agents/skills .claude/skills}; do
      if [ "$rel" = . ]; then hostdirs="$hostdirs$HOST_HOME
"; else hostdirs="$hostdirs$HOST_HOME/$rel
"; fi
    done
  fi
  i=0
  while [ $i -lt ${#SHARE_MAPS[@]} ]; do
    m=${SHARE_MAPS[$i]}; i=$((i + 1)); hostdirs="$hostdirs/${m#*=/}
"
  done
  for l in "$HOME"/.claude/skills/*; do
    [ -L "$l" ] || continue
    t=$(readlink "$l")
    if hp=$(map_prefix "$(dirname "$t")"); then hostdirs="$hostdirs$hp
"; fi
  done
  hostdirs=$(printf '%s' "$hostdirs" | sort -u)
  [ -n "$hostdirs" ] || return 0
  # 一次 ssh 取回这些目录在宿主机上的真实内容（每个目录最多 500 项）。
  # 只看普通文件、目录和符号链接：套接字之类本来就不会出现在共享目录里；废纸篓受系统保护也看不到
  while IFS= read -r cur; do
    to_vm "$cur" >/dev/null || return 3
    dirs+=("$cur")
  done <<< "$hostdirs"
  list=$(remote n list-dirs "${dirs[@]}") || return 2
  [ -n "$list" ] || return 2
  cur=""; vmdir=""
  while IFS= read -r line; do
    case "$line" in
      "D "*)
        cur=${line#D }; vmdir=$(to_vm "$cur") || vmdir=""
        if [ -n "$vmdir" ] && [ ! -d "$vmdir" ]; then
          missing="$missing$vmdir
"; parents="$parents$cur
"
        fi ;;
      "N "*)
        [ -n "$vmdir" ] || continue
        name=${line#N }
        if [ ! -e "$vmdir/$name" ] && [ ! -L "$vmdir/$name" ]; then
          # 以前刷新过仍然看不到的（比如文件名编码两边不一致），不再反复处理
          if [ -f "$skip" ] && grep -qxF -- "$vmdir/$name" "$skip"; then continue; fi
          missing="$missing$vmdir/$name
"; parents="$parents$cur
"
        fi ;;
    esac
  done <<EOF
$list
EOF
  [ -n "$missing" ] || return 0
  parents=$(printf '%s' "$parents" | sort -u)
  # 在这些目录里各新建再删除一个临时目录（只建文件不够，实测要目录的增删才会让缓存失效）
  remote i refresh <<< "$parents" || return 2
  # 缓存更新有一两秒延迟，最多等 10 秒
  tries=0
  while :; do
    still=""
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      if [ ! -e "$line" ] && [ ! -L "$line" ]; then still="$still$line
"; fi
    done <<EOF
$missing
EOF
    [ -z "$still" ] && break
    tries=$((tries + 1)); [ $tries -ge 10 ] && break
    sleep 1
  done
  n_missing=$(printf '%s' "$missing" | grep -c .)
  if [ -z "$still" ]; then
    echo "$(date '+%F %T') 共享目录缓存过期，已自动修复：$n_missing 项恢复可见（例如 $(printf '%s' "$missing" | head -n 1)）"
    return 0
  fi
  mkdir -p "$HEAL_STATE" && printf '%s' "$still" >> "$skip" || return 1
  echo "$(date '+%F %T') 共享目录有 $(printf '%s' "$still" | grep -c .) 项刷新后仍然看不到，以后不再重复处理：$(printf '%s' "$still" | head -n 3 | tr '\n' ' ')"
  return 1
}

