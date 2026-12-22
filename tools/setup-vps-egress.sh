#!/usr/bin/env bash
# FarHaven（远栖）VPS 专属加密出口一键幂等部署脚本（Ubuntu / Debian）。
# 部署 sing-box v1.14.10（Shadowsocks-2022 AEAD 2022-blake3-aes-256-gcm，无 TLS SNI 防宿主机 TUN 嗅探劫持）、开启 BBR 与 UFW。
set -euo pipefail
umask 077

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
  echo "请以 root 权限运行本脚本。" >&2
  exit 1
fi

SINGBOX_VERSION="${SINGBOX_VERSION:-1.14.10}"
SSH_PORT="${SSH_PORT:-22}"
LISTEN_PORT="${LISTEN_PORT:-8443}"
METHOD="2022-blake3-aes-256-gcm"
FORCE_ROTATE="${FORCE_ROTATE:-0}"
CONFIG_DIR="/etc/sing-box"
CONFIG_FILE="${CONFIG_DIR}/config.json"
META_FILE="${CONFIG_DIR}/egress-ss-meta.json"
SERVICE_FILE="/etc/systemd/system/sing-box-egress.service"

case "$(uname -m)" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) echo "不支持的 CPU 架构: $(uname -m)" >&2; exit 1 ;;
esac

echo "[1/6] 检查基础依赖..."
need_apt=0
for bin in curl jq openssl tar ss; do
  command -v "$bin" >/dev/null 2>&1 || need_apt=1
done
if [[ $need_apt -eq 1 ]]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends curl jq openssl tar iproute2 ca-certificates
fi

echo "[2/6] 安装 sing-box v${SINGBOX_VERSION} (${ARCH})..."
cur_ver=""
if command -v sing-box >/dev/null 2>&1; then
  cur_ver="$(sing-box version 2>/dev/null | head -n 1 | awk '{print $3}' || true)"
fi
if [[ "$cur_ver" != "$SINGBOX_VERSION" ]]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  url="https://github.com/SagerNet/sing-box/releases/download/v${SINGBOX_VERSION}/sing-box-${SINGBOX_VERSION}-linux-${ARCH}.tar.gz"
  curl -fsSL --retry 3 --connect-timeout 20 --max-time 300 -o "$tmp/sing-box.tar.gz" "$url"
  tar -xzf "$tmp/sing-box.tar.gz" -C "$tmp"
  install -m 0755 "$tmp/sing-box-${SINGBOX_VERSION}-linux-${ARCH}/sing-box" /usr/local/bin/sing-box
  rm -rf "$tmp"
  trap - EXIT
fi
/usr/local/bin/sing-box version | head -n 1

echo "[3/6] 开启内核 BBR..."
cat > /etc/sysctl.d/99-farhaven-bbr.conf <<'EOF'
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
EOF
sysctl -p /etc/sysctl.d/99-farhaven-bbr.conf >/dev/null 2>&1 || sysctl --system >/dev/null 2>&1 || true

echo "[4/6] 生成或复用 Shadowsocks-2022 密钥..."
mkdir -p "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR"

if [[ -f "$META_FILE" && "$FORCE_ROTATE" != "1" ]]; then
  PASSWORD="$(jq -r '.password' "$META_FILE")"
else
  PASSWORD="$(/usr/local/bin/sing-box generate rand --base64 32)"
  jq -n \
    --arg method "$METHOD" \
    --arg password "$PASSWORD" \
    --argjson port "$LISTEN_PORT" \
    '{method:$method, password:$password, server_port:$port}' \
    > "$META_FILE"
  chmod 600 "$META_FILE"
fi

jq -n \
  --arg method "$METHOD" \
  --arg password "$PASSWORD" \
  --argjson port "$LISTEN_PORT" \
  '{
    log: { level: "warn", timestamp: true },
    inbounds: [
      {
        type: "shadowsocks",
        tag: "ss-in",
        listen: "::",
        listen_port: $port,
        method: $method,
        password: $password
      }
    ],
    outbounds: [
      {
        type: "direct",
        tag: "direct"
      }
    ],
    route: {
      rules: [
        {
          ip_is_private: true,
          action: "reject"
        }
      ],
      final: "direct"
    }
  }' > "$CONFIG_FILE"
chmod 600 "$CONFIG_FILE"

/usr/local/bin/sing-box check -c "$CONFIG_FILE"

echo "[5/6] 配置并启动 systemd 服务..."
cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=FarHaven Egress (sing-box Shadowsocks-2022)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/sing-box run -c ${CONFIG_FILE}
Restart=always
RestartSec=3
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable sing-box-egress >/dev/null 2>&1
systemctl restart sing-box-egress
sleep 1
systemctl is-active --quiet sing-box-egress
ss -tlnp | grep -q ":${LISTEN_PORT} "

echo "[6/6] 检查防火墙..."
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow "${SSH_PORT}/tcp" >/dev/null
  ufw allow "${LISTEN_PORT}/tcp" >/dev/null
  ufw allow "${LISTEN_PORT}/udp" >/dev/null
fi

SERVER_IP="$(curl -4 -fsS --max-time 6 https://ipv4.icanhazip.com 2>/dev/null | tr -d '[:space:]' || true)"
if [[ -z "$SERVER_IP" ]]; then
  SERVER_IP="$(hostname -I | awk '{print $1}')"
fi

echo "=== FARHAVEN_EGRESS_CLIENT_INFO_BEGIN ==="
jq -n \
  --arg server "$SERVER_IP" \
  --argjson server_port "$LISTEN_PORT" \
  --arg method "$METHOD" \
  --arg password "$PASSWORD" \
  '{server:$server, server_port:$server_port, method:$method, password:$password}'
echo "=== FARHAVEN_EGRESS_CLIENT_INFO_END ==="
