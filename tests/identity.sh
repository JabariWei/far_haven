#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
. desktop/root/usr/local/lib/identity.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
for field in "${identity_fields[@]}"; do printf -v "$field" '%s' "$field sample"; done
VENDOR="Dell Inc."
save_identity identity
unset VENDOR
load_identity identity
[ "$VENDOR" = "Dell Inc." ]
printf '%s\n' 'touch unexpected' >>identity
if load_identity identity || [ -e unexpected ]; then exit 1; fi
save_identity identity
sed 's/^PRODUCT=.*/PRODUCT=$(touch unexpected)/' identity >literal
load_identity literal
[ "$PRODUCT" = '$(touch unexpected)' ] && [ ! -e unexpected ] || exit 1
grep -v '^UUID=' identity >partial
if load_identity partial; then exit 1; fi
echo "identity: OK"
