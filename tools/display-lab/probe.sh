#!/usr/bin/env bash
# 主机端实测入口：x11 -> 3000，portal -> 3199；只读接收并 ACK，绝不注入输入。
set -euo pipefail

valid_name() { local LC_ALL=C; [[ $1 =~ ^[a-z0-9][a-z0-9-]{0,19}$ ]]; }
usage() { echo "用法: $0 <goldcage-wbqa-desktop-1|goldcage-displayqa-<项目名>-desktop-1> <x11|portal>" >&2; exit 2; }

[[ $# -eq 2 ]] || usage
case "$1" in
  goldcage-wbqa-desktop-1) ;;
  goldcage-displayqa-*-desktop-1) p=${1#goldcage-displayqa-}; valid_name "${p%-desktop-1}" || usage ;;
  *) usage ;;
esac
case "$2" in x11) port=3000 ;; portal) port=3199 ;; *) usage ;; esac

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
ws="$here/../ws.py"
[[ -r $ws ]] || { echo "找不到 $ws" >&2; exit 1; }

{
  cat "$ws"
  cat <<PY
import os, socket, subprocess, sys, time
PORT = $port
def fail(msg): sys.exit(f"probe: {msg}")
host = socket.gethostname()
if host != "stillbay-wbqa" and not (host.startswith("stillbay-displayqa-") and len(host) > 19):
    fail(f"拒绝非 QA 容器 hostname={host!r}")
env = dict(os.environ, DISPLAY=":1", XAUTHORITY="/config/.XDG/Xauthority")
try:
    w, h = map(int, subprocess.check_output(["xdotool", "getdisplaygeometry"], env=env, text=True).split())
except Exception as e:
    fail(f"xdotool getdisplaygeometry 失败: {e}")
settings = {"displayId": "primary", "encoder": "h264enc", "video_crf": 20, "video_fullcolor": False,
            "framerate": 60, "scaling_dpi": 96, "initialClientWidth": w, "initialClientHeight": h}
t0 = time.monotonic(); got = 0
try:
    with closing(WS(f"ws://127.0.0.1:{PORT}/api/websockets")) as ws:
        ws.send("SETTINGS," + json.dumps(settings, separators=(",", ":")))
        end = t0 + 120
        while True:
            kind, data = ws.recv(deadline=end)
            if kind != 2: continue
            got += len(data)
            if len(data) >= 4 and data[0] == 4:
                ws.send(f"CLIENT_FRAME_ACK {(data[2] << 8) | data[3]} 0 {time.time() * 1000:.1f} {got}")
            if len(data) > 12 and data[0] == 4 and (data[1] & 15) == 1:
                fw, fh = struct.unpack(">HH", data[6:10])
                if (fw, fh) != (w, h):
                    fail(f"首个关键帧实际尺寸 {fw}x{fh} 与期望外层屏幕 {w}x{h} 不一致；请先固定外层尺寸，再重启 QA 采集服务后重测")
                print(f"OK port={PORT} {fw}x{fh} first_keyframe={time.monotonic() - t0:.3f}s bytes={len(data)}", flush=True)
                break
except (EOFError, TimeoutError, OSError, RuntimeError, ValueError) as e:
    fail(f"未取得 H264 关键帧（{e}）；请确认 QA 流在运行，并经原 X11 链路检查 GNOME 共享授权/Portal 确认后重试")
PY
} | docker exec -i -u abc "$1" /usr/bin/python3 -I -u -
