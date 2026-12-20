# 每行 KEY=value；兼容旧版生成的反斜杠转义（例如 Dell\ Inc.）。
identity_fields=(VENDOR PRODUCT FAMILY VERSION BOARD CHASSIS BIOS_VENDOR BIOS_VERSION BIOS_DATE SERIAL BOARD_SERIAL UUID)

load_identity() {
  local file=$1 key value seen=" "
  while IFS='=' read -r key value || [ -n "$key" ]; do
    case "$key" in ''|\#*) continue ;; esac
    [[ "$key" =~ ^[A-Z_]+$ && " ${identity_fields[*]} " == *" $key "* ]] || return 1
    [[ "$seen" != *" $key "* && -n "$value" ]] || return 1
    # read 只还原反斜杠，不执行变量、重定向或命令替换。
    IFS= read "$key" <<<"$value" || return 1
    seen+="$key "
  done < "$file" || return 1
  for key in "${identity_fields[@]}"; do [[ "$seen" == *" $key "* ]] || return 1; done
}

save_identity() (
  local file=$1 tmp key
  tmp=$(mktemp "$file.XXXXXX") || return 1
  trap 'rm -f "$tmp"' EXIT
  for key in "${identity_fields[@]}"; do
    [ -n "${!key}" ] && printf '%s=%q\n' "$key" "${!key}" || return 1
  done >"$tmp" || return 1
  mv "$tmp" "$file"
)
