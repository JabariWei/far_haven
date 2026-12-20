#!/bin/bash
# 只解析配置，不访问 Docker 引擎。也支持 COMPOSE_BIN 指向独立的 Compose 可执行文件。
set -eu -o pipefail
cd "$(dirname "$0")/.."
root=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp compose*.yaml "$tmp"
cp .env.example "$tmp/base.env"
cd "$tmp"
unset COMPOSE_FILE COMPOSE_PROJECT_NAME DATA_DIR DATA_VOLUME BOX_HOSTNAME DESKTOP_PORT SINGBOX_CONFIG \
  CODE_DIR DOWNLOADS_DIR DESKTOP_DIR SKILLS_DIR
compose() {
  if [ -n "${COMPOSE_BIN:-}" ]; then "$COMPOSE_BIN" "$@"
  else docker compose "$@"; fi
}
for instance in main work; do
  BOX_HOSTNAME="test-$instance" DATA_VOLUME="user-$instance" \
    compose -f compose.yaml -f compose.dmi.yaml -p "test-$instance" --env-file base.env config --format json >"$instance.json"
done
perl -MJSON::PP -0777 -e '
  my %seen;
  while (<>) {
    my $c = decode_json($_);
    my $d = $c->{services}{desktop};
      die "unexpected network" unless $d->{network_mode} eq "service:net";
      die "unguarded startup" unless $d->{depends_on}{net}{condition} eq "service_healthy"
        && $d->{entrypoint}[2] =~ m{/sys/class/net/tun0};
      die "raw packets allowed" unless grep { $_ eq "NET_RAW" } @{$d->{cap_drop}};
      my $net = $c->{services}{net};
      die "missing gateway" unless $net->{build}{context} =~ m{/proxy/gateway$}
        && join(" ", @{$net->{healthcheck}{test}}) eq "CMD /usr/local/bin/gateway health";
    die "unexpected port" unless $c->{services}{net}{ports}[0]{host_ip} eq "127.0.0.1";
    my @vols = grep { $_->{type} eq "volume" } @{$d->{volumes}};
    die "expected /config + four fallback volumes" unless @vols == 5;
    for my $m (@vols) {
      my $v = $c->{volumes}{$m->{source}};
      die "shared $m->{target}" if !$v->{name} || $seen{$v->{name}}++;
      die "unprotected /config" if $m->{target} eq "/config" && !$v->{external};
    }
  }
' main.json work.json
echo "compose: OK"
