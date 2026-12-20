#!/bin/bash
# Run with bash; all writes, SSH, tmux and setup targets are isolated fixtures.
set -euo pipefail
root=$(cd "$(dirname "$0")/../desktop/root" && pwd -P)
scripts="$root/opt/claude-vm-hostrun/scripts"
dir=$(mktemp -d "${TMPDIR:-/tmp}/hostrun.XXXXXXXX")
dir=$(cd "$dir" && pwd -P)
trap 'rm -rf "$dir"' EXIT
unset HOSTRUN_CONF HOSTRUN_FG_NAME HOST_HOME ZDOTDIR BASH_ENV
export HOME="$dir/container" HOST_FIXTURE="$dir/host" FAKE="$dir/fake"
export PATH="$FAKE:$root/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
mkdir -p "$HOME" "$HOST_FIXTURE" "$FAKE" "$dir/share/sub" "$dir/outside"
setup() { bash "$root/usr/local/bin/box-hostrun-setup" "$@"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
expect() {
  local want=$1 rc=0; shift
  "$@" > "$dir/stdout" 2> "$dir/stderr" || rc=$?
  if [ "$rc" != "$want" ]; then
    cat "$dir/stdout" "$dir/stderr" >&2
    fail "$*: expected $want, got $rc"
  fi
}
cat > "$FAKE/ssh" <<'SH'
#!/bin/bash
set -eu
[[ ${SSH_FAIL:-} != yes ]] || exit 255
[[ " $* " == *" testmac "* ]] || exit 91
export HOME="$HOST_FIXTURE"
cd "$HOME"
if [ "${1:-}" = -n ]; then exec </dev/null; fi
exec /bin/zsh -fc "${!#}"
SH
cat > "$FAKE/ssh-keygen" <<'SH'
#!/bin/bash
while [ "$1" != -f ]; do shift; done
echo fake > "$2"
echo fake > "$2.pub"
SH
cat > "$FAKE/tmux" <<'SH'
#!/bin/bash
set -eu
if [ "$1" = -V ]; then echo fake; exit 0; fi
shift 4
case "$1" in
  new-session)
    [[ ${FAIL_LAUNCH:-} != yes ]] || exit 1
    task="$HOME/.session-$4"
    # Delay before the server reports an active session to exercise the launch race.
    touch "$HOME/.launching-$4"
    sleep 0.2
    mkdir "$task"
    shift 4
    ( "$@"; rmdir "$task" ) </dev/null >/dev/null 2>&1 &
    ;;
  has-session) test -d "$HOME/.session-${3#=}" ;;
  ls) exit 1 ;;
  *) exit 92 ;;
esac
SH
printf '#!/bin/bash\nexit 0\n' > "$FAKE/timeout"
printf '#!/bin/bash\necho 1000\n' > "$FAKE/id"
printf '#!/bin/bash\necho 1073741824\n' > "$FAKE/sysctl"
for name in brew launchctl su; do printf '#!/bin/bash\nexit 93\n' > "$FAKE/$name"; done
chmod +x "$FAKE"/*

hostrun --help >/dev/null
setup --help >/dev/null
expect 1 setup --host-user test --host-ip 'bad; echo unsafe'
expect 1 setup --host-user test --alias $'host\nProxyCommand bad'

. "$scripts/files.sh"
file="$dir/config"
for content in $'E\nkeep\nB' $'B\nmissing' $'E' $'B\nE\nB\nE'; do
  printf %s "$content" > "$file"
  if edit_file "$file" block B E new 2>/dev/null; then fail "accepted malformed block"; fi
  [ "$(cat "$file")" = "$content" ] || fail "damaged malformed block"
done
printf 'before\nB\nold\nE\nafter' > "$file"
edit_file "$file" block B E new
edit_file "$file" block B E new
printf 'before\nB\nnew\nE\nafter' | cmp - "$file"
ln -s "$file" "$dir/link"
if edit_file "$dir/link" write bad 2>/dev/null; then fail "overwrote link"; fi
if (ulimit -f 1; edit_file "$file" write "$(printf '%05000d' 1)") 2>/dev/null; then fail "ignored failed write"; fi
printf 'before\nB\nnew\nE\nafter' | cmp - "$file"

zshenv="$HOST_FIXTURE/.zshenv"
printf 'before=ok\n# <<< claude-vm-hostrun <<<\nkeep=1\n# >>> claude-vm-hostrun >>>\n' > "$zshenv"
cp "$zshenv" "$dir/original"
if HOME="$HOST_FIXTURE" bash "$scripts/setup-host.sh" 2>/dev/null; then fail "accepted reversed markers"; fi
cmp "$zshenv" "$dir/original"
printf 'before=ok\n# >>> claude-vm-hostrun >>>\nexport TOKEN=legacy\n# <<< claude-vm-hostrun <<<\nafter=ok' > "$zshenv"
cat > "$HOST_FIXTURE/.zshrc" <<'ZSH'
export VERY_SECRET=never_persist_this
export PATH="$HOME/my bin:$PATH"
ZSH
mkdir "$HOST_FIXTURE/my bin" "$HOST_FIXTURE/code"
printf '#!/bin/bash\necho task-path\n' > "$HOST_FIXTURE/my bin/test-tool"
chmod +x "$HOST_FIXTURE/my bin/test-tool"
SSH_FAIL=yes expect 2 setup --host-user test --host-ip 192.0.2.4 --alias testmac --map "$dir/share=$HOST_FIXTURE/code"
expect 0 setup
printf 'before=ok\nafter=ok' | cmp - "$zshenv"
config="$HOST_FIXTURE/.config/claude-vm-hostrun"
grep -Fq "$HOST_FIXTURE/my bin" "$config/path"
if grep -q never_persist_this "$config/path" "$zshenv"; then fail "saved exported secrets"; fi
envfile="$HOME/.config/claude-vm-hostrun/env"
grep -qx 'HOST_ALIAS=testmac' "$envfile"
grep -qx 'HOST_IP=192.0.2.4' "$envfile"
grep -Fq 'FarHaven（远栖）' "$HOME/.claude/CLAUDE.md"
grep -Fq 'FarHaven（远栖）' "$HOME/.claude/skills/claude-vm-hostrun/SKILL.md"
if grep -Eq '静湾|Stillbay' "$HOME/.claude/CLAUDE.md" "$HOME/.claude/skills/claude-vm-hostrun/SKILL.md"; then fail "retained old brand"; fi
if grep -q '{{' "$HOME/.claude/skills/claude-vm-hostrun/SKILL.md"; then fail "unrendered template"; fi
echo 'SHARE_MAPS+=( /stale=/unmounted )' >> "$envfile"
rm "$zshenv"
expect 0 setup
[ ! -e "$zshenv" ] || fail "created .zshenv"
if grep -q stale "$envfile"; then fail "retained old mount"; fi
grep -q "$dir/share" "$envfile"
[ "$(grep -c '^Host testmac$' "$HOME/.ssh/config")" = 1 ]

python3 -I -B - "$scripts" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from paths import mounts
assert dict(mounts([
    r"10 4 1:2 /me/a\040b /workspace/code rw - virtiofs /run/host_mark/Users rw",
    r"11 4 1:3 /var/lib/docker/volumes/empty/_data /skills rw - ext4 /dev/x rw",
])) == {"/workspace/code": "/Users/me/a b", "/skills": None}
PY
printf 'SHARE_MAPS+=( %q %q )\n' "$dir/share/sub=$HOST_FIXTURE/other" "$dir/second=$HOST_FIXTURE/code/deep" >> "$envfile"
ln -s "$dir/share/sub" "$dir/alias"
[ "$(hostrun --path "$dir/alias/./x")" = "$HOST_FIXTURE/other/x" ]
[ "$(hostrun --path "$dir/share//sub/../dir/file")" = "$HOST_FIXTURE/code/dir/file" ]
expect 1 hostrun --path "$dir/share/../outside" "$dir/share-more"
mkdir -p "$dir/second/demo"
touch "$dir/second/demo/SKILL.md"
hostrun --link-skill "$HOST_FIXTURE/code/deep/demo" >/dev/null
[ "$(readlink "$HOME/.claude/skills/demo")" = "$dir/second/demo" ]
ln -s "$dir/outside" "$dir/share/sub/link"
touch "$dir/share/sub/file" "$dir/outside/private"
chmod 600 "$dir/share/sub/file" "$dir/outside/private"
expect 1 hostrun --fixperms "$dir/share" "$dir/share/../outside" "$dir/share/sub/link/private"
hostrun --fixperms "$dir/share/sub/file" >/dev/null
python3 -I - "$dir" <<'PY'
import os, sys
assert os.stat(sys.argv[1]+"/share/sub/file").st_mode & 0o020
assert not os.stat(sys.argv[1]+"/outside/private").st_mode & 0o020
PY

[ "$(hostrun -H test-tool)" = task-path ]
[ "$(hostrun -t -H test-tool)" = task-path ]
[ "$(hostrun -H printf '%s' "a'b =ls \$x")" = "a'b =ls \$x" ]
[ "$(printf stdin | hostrun -H cat)" = stdin ]
expect 17 hostrun -H 'echo output; echo diagnostic >&2; exit 17'
grep -qx output "$dir/stdout"
grep -qx diagnostic "$dir/stderr"
expect 5 env FAIL_LAUNCH=yes hostrun -H -d bad true
[ ! -f "$HOST_FIXTURE/.cache/vmjobs/bad.meta" ]
hostrun -H -d race 'echo winner; sleep 2; exit 23' >/dev/null &
first=$!
for i in {1..100}; do
  [ ! -f "$HOST_FIXTURE/.launching-race" ] || break
  sleep 0.02
done
[ -f "$HOST_FIXTURE/.launching-race" ] || fail "job not submitted"
expect 4 hostrun -H -d race 'echo overwritten'
wait "$first"
expect 23 hostrun --wait race -T 6
grep -qx winner "$dir/stdout"
expect 23 hostrun --attach race
hostrun --log race | grep -qx 'EXIT=23'
hostrun --clean >/dev/null
expect 1 hostrun --log race

hostrun --shim test-tool >/dev/null
SSH_FAIL=yes expect 1 hostrun --unshim test-tool
[ -x "$HOME/.local/bin/test-tool" ]
hostrun --unshim test-tool >/dev/null
pids=()
for n in {1..12}; do
  edit_file "$config/manifest" set shim "tool.$n" &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
[ "$(hostrun --manifest | grep -c '^shim tool\.')" = 12 ]
hostrun --unshim tool.1 >/dev/null
[ "$(hostrun --manifest | grep -c '^shim tool\.')" = 11 ]
expect 1 setup
grep -q '同步失败' "$dir/stderr"
echo 'hostrun offline tests passed'
