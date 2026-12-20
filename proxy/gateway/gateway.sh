#!/bin/bash
# Runs only inside net's private network namespace. Never flush Docker's tables.
set -euo pipefail
umask 077
config=/etc/sing-box/config.json
runtime=/run/goldcage.json
mark=7451

healthy() {
    [[ -d /sys/class/net/tun0 ]] &&
        nft list chain inet goldcage output | grep -q 'policy drop' &&
        nft list chain inet goldcage output | grep -q 'ip daddr @verified'
}

country_list() {
    local raw=${1:-} part
    [[ -n $raw ]] || return 0
    local IFS=,
    for part in $raw; do
        part=${part#"${part%%[![:space:]]*}"}
        part=${part%"${part##*[![:space:]]}"}
        [[ -n $part ]] || continue
        [[ $part =~ ^[A-Za-z]{2}$ ]] || return 1
    done
}

ipv4() {
    local address=$1 part
    [[ $address =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
    for part in ${address//./ }; do
        [[ $part == 0 || $part != 0* ]] && (( 10#$part < 256 )) || return 1
    done
    [[ $address != 0.* && $address != 127.* && ${address%%.*} -lt 224 ]]
}

# No bootstrap DNS exception: a hostname must already be pinned by Docker.
resolve() {
    local host=$1 address
    if ipv4 "$host"; then
        printf '%s\n' "$host"
        return
    fi
    address=$(awk -v host="$host" '$1 !~ /:/ {
        for (i=2; i<=NF && $i !~ /^#/; i++) if ($i==host) { print $1; exit }
    }' /etc/hosts)
    ipv4 "$address" || {
        echo "Gateway: proxy must be IPv4 or pinned in net.extra_hosts" >&2
        return 1
    }
    printf '%s\n' "$address"
}

select_tun() {
    local address route
    # Docker's second bridge often owns 172.19.0.1. Check before creating tun0:
    # a directly attached destination has no "via" and is unsafe to reuse.
    for address in 172.19.0.1 10.255.255.1; do
        [[ ${ip%.*} != "${address%.*}" ]] || continue
        route=$(ip -4 route get "$address" 2>/dev/null) || continue
        if [[ $route == *" via "* ]]; then
            printf '%s/30\n' "$address"
            return
        fi
    done
    echo "Gateway: no free TUN subnet" >&2
    return 1
}

prepare() {
    local host tun
    # Read once. Validate before using any value in the nft input or runtime JSON.
    jq -es '
        if length != 1 then error("expected a single configuration") else .[0] end
        | select((.outbounds | length) == 1 and .route.final == "upstream-proxy")
        | select((.inbounds | length) == 1 and .inbounds[0].type == "tun"
            and .inbounds[0].interface_name == "tun0" and .inbounds[0].auto_route == true)
        | select(.outbounds[0] | .tag == "upstream-proxy" and .type == "socks"
            and (.version // "5") == "5" and .detour == null
            and (.server | type == "string" and test("\\A[A-Za-z0-9.-]+\\z"))
            and (.server_port | type == "number" and . == floor and . >= 1 and . <= 65535))
    ' "$config" > "$runtime.tmp" || {
        echo "Gateway: expected a single SOCKS5 upstream and tun0" >&2
        return 1
    }
    host=$(jq -r '.outbounds[0].server' "$runtime.tmp")
    ip=$(resolve "$host")
    port=$(jq -r '.outbounds[0].server_port' "$runtime.tmp")
    # Preserve custom subnets and the on-disk instance configuration.
    tun=$(jq -r '.inbounds[0].address[0]' "$runtime.tmp")
    if [[ $tun == 172.19.0.1/30 ]]; then
        tun=$(select_tun)
    fi
    jq --arg ip "$ip" --arg tun "$tun" --argjson mark "$mark" '
        if .inbounds[0].address[0] == "172.19.0.1/30" then .inbounds[0].address[0] = $tun else . end |
        .outbounds[0] |= (.server = $ip | .routing_mark = $mark)
    ' "$runtime.tmp" > "$runtime"
    rm -f "$runtime.tmp"
    sing-box check -c "$runtime"
}

firewall() {
    local ssh_rule= gateway
    if [[ -n ${EXPECTED_EGRESS_IPV4:-} ]]; then
        ipv4 "$EXPECTED_EGRESS_IPV4" || { echo "Gateway: invalid pinned exit" >&2; return 1; }
    fi
    country_list "${BLOCKED_EGRESS_COUNTRIES:-}" || { echo "Gateway: invalid blocked countries" >&2; return 1; }
    country_list "${ALLOWED_EGRESS_COUNTRIES:-}" || { echo "Gateway: invalid allowed countries" >&2; return 1; }
    if [[ ${ALLOW_HOSTRUN_SSH:-0} == 1 ]]; then
        gateway=$(resolve host.docker.internal)
        [[ $gateway =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.) ]] || {
            echo "Gateway: HostRun requires a private Docker host address" >&2
            return 1
        }
        ssh_rule="add rule inet goldcage output ip daddr $gateway tcp dport 22 accept"
    fi
    # Single transaction. No accept-all interval on reload; no blanket established
    # exception: old outbound connections must not escape when the TUN disappears.
    # Always start closed (@verified empty). Only the probe process may use 7452.
    # Both marks require privileges dropped by the desktop container.
    nft -f - <<EOF
add table inet goldcage
add set inet goldcage verified { type ipv4_addr; flags timeout; }
flush set inet goldcage verified
add chain inet goldcage output { type filter hook output priority filter; policy drop; }
flush chain inet goldcage output
add rule inet goldcage output ip daddr 127.0.0.11 counter drop
add rule inet goldcage output oifname "lo" accept
add rule inet goldcage output oifname "tun0" accept
add rule inet goldcage output ct direction reply ct state established tcp sport 3000 accept
add rule inet goldcage output meta mark 7452 ip daddr $ip tcp dport $port accept
add rule inet goldcage output meta mark $mark ip daddr @verified tcp dport $port accept
add rule inet goldcage output meta mark $mark ip daddr @verified meta l4proto udp accept
$ssh_rule
add rule inet goldcage output counter drop
EOF
    printf '{"verified":false,"state":"blocked: awaiting initial egress verification"}\n' > /run/goldcage-egress.json.tmp
    mv -f /run/goldcage-egress.json.tmp /run/goldcage-egress.json
}

case "${1:-}" in
    health) healthy; exit ;;
    configure) prepare; firewall; exit ;;
esac

# Keep PID 1 and the namespace alive even if sing-box exits. A proxy outage
# alone needs no restart: each new connection dials the same SOCKS5 endpoint.
pid=
monitor=
stop() {
    nft flush set inet goldcage verified 2>/dev/null || :
    if [[ -n $monitor ]]; then
        kill -TERM "$monitor" 2>/dev/null || :
        wait "$monitor" 2>/dev/null || :
        monitor=
    fi
    if [[ -n $pid ]]; then
        kill -TERM "$pid" 2>/dev/null || :
        wait "$pid" 2>/dev/null || :
        pid=
    fi
}
trap 'stop; exit 0' TERM INT
trap 'stop' HUP
while :; do
    # A failed reload must not tear down the shared namespace or remove the
    # last policy. No TUN is created until both of these steps succeed.
    if ! "$0" configure; then
        echo "Gateway: invalid configuration or unavailable firewall" >&2
        sleep 5
        continue
    fi
    sing-box run -c "$runtime" &
    pid=$!
    python3 /usr/local/lib/egress.py &
    monitor=$!
    wait -n || :
    stop
    echo "Gateway: restarting sing-box with outbound filtering still active" >&2
    sleep 2
done
