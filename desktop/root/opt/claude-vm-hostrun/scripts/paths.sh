path_op() {
  python3 -I "$SCRIPTS/paths.py" "$1" "$2" "$HOST_HOME" "$SHARE_ROOT" \
    ${SHARE_MAPS[@]+"${SHARE_MAPS[@]}"}
}

map_prefix() { path_op mapped "$1"; }
to_vm() { path_op reverse "$1"; }
to_host() {
  local cur=$1 rest="" target
  path_op host "$cur" && return 0
  # 旧版 macOS 客户端还可能传 Finder 替身。
  [[ $OSTYPE == darwin* ]] && command -v swift >/dev/null || return 1
  [[ $cur == /* ]] || cur="$PWD/$cur"
  while [[ -n $cur && $cur != / ]]; do
    if is_alias_file "$cur"; then
      target=$(resolve_alias "$cur") || return 1
      path_op host "$target$rest"
      return $?
    fi
    rest="/${cur##*/}$rest"
    cur=${cur%/*}
  done
  return 1
}

# ---------- Finder 替身 ----------
is_alias_file() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ "$(head -c 4 "$1" 2>/dev/null)" = "book" ]
}
resolve_alias() {
  HR_ALIAS="$1" swift -e '
import Foundation
let u = URL(fileURLWithPath: ProcessInfo.processInfo.environment["HR_ALIAS"]!)
var stale = false
if let d = try? URL.bookmarkData(withContentsOf: u),
   let r = try? URL(resolvingBookmarkData: d, options: [.withoutUI, .withoutMounting], bookmarkDataIsStale: &stale) {
  print(r.path)
} else { exit(1) }' 2>/dev/null
}

