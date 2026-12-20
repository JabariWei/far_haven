#!/usr/bin/env python3
"""QA 性能对照：x11:3000 / portal:3199；容器内收帧+ACK，宿主机 ffmpeg 离线解码采样。"""
import base64
import json
import os
import re
import statistics
import struct
import subprocess
import sys

CID = "goldcage-wbqa-desktop-1"
PORTS = {"x11": 3000, "portal": 3199}
IDLE_N = 10
FFMPEG_TIMEOUT = 60


def die(msg):
    print(f"bench: {msg}", file=sys.stderr)
    sys.exit(1)


def parse_records(data):
    events, frames, i = [], [], 0
    while i < len(data):
        tag = data[i]
        i += 1
        if tag == 69:  # E + JSON 行
            j = data.index(b"\n", i)
            events.append(json.loads(data[i:j]))
            i = j + 1
        elif tag == 70:  # F + >QHI(ns, frame_id, len) + payload
            ns, fid, n = struct.unpack_from(">QHI", data, i)
            i += 14
            if i + n > len(data):
                raise ValueError("截断的帧记录")
            frames.append((ns, fid, data[i:i + n]))
            i += n
        else:
            raise ValueError(f"未知记录类型 {tag}")
    return events, frames


def main():
    if len(sys.argv) != 3 or sys.argv[1] != CID or sys.argv[2] not in PORTS:
        die("用法: python3 -B tools/display-lab/bench.py goldcage-wbqa-desktop-1 <x11|portal>")
    link, port = sys.argv[2], PORTS[sys.argv[2]]
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "..", "ws.py"), encoding="utf-8") as f:
        ws_src = f.read()
    with open(os.path.join(here, "scroll.py"), "rb") as f:
        scroll_b64 = base64.b64encode(f.read()).decode()
    orch = ORCH.replace("__PORT__", str(port)).replace("__SCROLL__", scroll_b64)
    try:
        proc = subprocess.run(
            ["docker", "exec", "-i", "-u", "abc", CID, "/usr/bin/python3", "-I", "-u", "-"],
            input=(ws_src + "\n" + orch).encode(),
            stdout=subprocess.PIPE,
            timeout=40,
        )
    except subprocess.TimeoutExpired:
        die("容器端超时（仅终止本机 docker exec；容器内受 25s 上限自限并清理）")
    except OSError as e:
        die(f"无法执行 docker: {e}")
    try:
        events, frames = parse_records(proc.stdout)
    except Exception as e:
        die(f"解析容器输出失败: {e} (rc={proc.returncode})")
    errs = [e["error"] for e in events if "error" in e]
    done = next((e for e in events if e.get("done")), None)
    if proc.returncode != 0 or errs or done is None:
        die(errs[0] if errs else f"容器端失败 rc={proc.returncode}")
    if len(frames) < 2:
        die("编码帧不足")

    expected_keys = ["a"] * IDLE_N + ["s"] + ["a"] * IDLE_N + ["d"]
    sends = done["sends"]
    app_keys = done["app_keys"]
    if [k for k, _ in sends] != expected_keys:
        die("容器发送按键序列异常")
    if [k for k, _ in app_keys] != expected_keys:
        counts = {k: sum(1 for x, _ in app_keys if x == k) for k in "asd"}
        die(f"键盘输入未全部送达: a={counts['a']}/{2 * IDLE_N} s={counts['s']}/1 d={counts['d']}/1")
    app_ns = [ns for _, ns in app_keys]

    first = frames[0][2]
    if len(first) <= 12 or first[0] != 4 or (first[1] & 15) != 1:
        die("首帧不是完整的 H.264 关键帧")
    key_w, key_h = struct.unpack(">HH", first[6:10])
    exp_w, exp_h = int(done["width"]), int(done["height"])
    if (key_w, key_h) != (exp_w, exp_h):
        die(f"首个关键帧实际尺寸 {key_w}x{key_h} 与期望外层屏幕 {exp_w}x{exp_h} 不一致；"
            "请先固定外层尺寸，再重启 QA 采集服务后重测")
    off = int(done["h264_offset"])

    def has_start(buf, pos):
        return buf[pos:pos + 4] == b"\x00\x00\x00\x01" or buf[pos:pos + 3] == b"\x00\x00\x01"

    # 偏移由首帧包头后的首个 Annex B 起始码确认（pixelflux 12 字节头后实测为 00 00 00 01）。
    found = re.search(rb"\x00\x00(?:\x00)?\x01", first[12:])
    if not found or 12 + found.start() != off or not has_start(first, off):
        die(f"H.264 数据偏移校验失败: reported={off}")
    parts = []
    for ns, fid, buf in frames:
        if len(buf) <= off or not has_start(buf, off):
            die(f"帧 {fid} 在偏移 {off} 处没有 Annex B 起始码")
        parts.append(buf[off:])
    stream = b"".join(parts)

    # 离线解码：只输出 y=80 与 y=180 两行像素（640x2），内存固定；run 带超时，避免 stderr/额外帧死锁。
    cw = 640
    row = cw * 3
    fsz = row * 2
    # yuv420p 上 crop 高度必须为偶数：先裁 640x102（y=80..181）转 rgb24，再取其中 y=0 与 y=100 两行。
    filter_graph = (
        "[0:v]crop=640:102:0:80,format=rgb24,split=2[a][b];"
        "[a]crop=640:1:0:0[r1];"
        "[b]crop=640:1:0:100[r2];"
        "[r1][r2]vstack=inputs=2[out]"
    )
    cmd = [
        "ffmpeg", "-v", "error", "-f", "h264", "-i", "pipe:0",
        "-filter_complex", filter_graph, "-map", "[out]",
        "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
    ]
    try:
        dec = subprocess.run(cmd, input=stream, capture_output=True, timeout=FFMPEG_TIMEOUT)
    except subprocess.TimeoutExpired:
        die(f"ffmpeg 解码超时（>{FFMPEG_TIMEOUT}s）")
    except OSError as e:
        die(f"无法启动 ffmpeg: {e}")
    if dec.returncode != 0:
        die(f"ffmpeg 解码失败 rc={dec.returncode}: {dec.stderr.decode(errors='replace').strip()[:300]}")
    raw = dec.stdout
    if len(raw) % fsz:
        die(f"ffmpeg 输出长度 {len(raw)} 不是整帧")
    if len(raw) // fsz != len(frames):
        die(f"解码帧数 {len(raw) // fsz} 与收到帧数 {len(frames)} 不一致")

    toggle_k = 80 * 3
    mark_k = 528 * 3
    bit_k = [(176 + 32 * bit) * 3 for bit in range(10)]
    bg_k = row + 620 * 3
    samples = []
    for i in range(len(frames)):
        buf = raw[i * fsz:(i + 1) * fsz]
        r, g, b = buf[bg_k:bg_k + 3]
        bg_ok = b > r + 12 and g > r + 8  # 特征底色：深青
        r, g, b = buf[mark_k:mark_k + 3]
        mark_ok = r > 170 and r > g + 50 and g > b + 25  # 固定标记：橙色
        flag = int(sum(buf[toggle_k:toggle_k + 3]) > 384)
        num = 0
        for bit, k in enumerate(bit_k):
            if sum(buf[k:k + 3]) > 384:
                num |= 1 << bit
        samples.append((flag, num, bg_ok and mark_ok))

    # 仅允许预热开头（首个标记确认前）有无标记帧；正式统计前必须确认，其后不允许。
    ts = [f[0] for f in frames]
    formal_start = sends[0][1]
    first_marked = next((i for i, s in enumerate(samples) if s[2]), None)
    if first_marked is None:
        die("未解码到带特征底色/固定标记的帧")
    if ts[first_marked] >= formal_start:
        die("正式统计前（预热阶段）未确认特征底色/固定标记")
    if any(not s[2] for s in samples[first_marked:]):
        die("标记确认后仍有帧缺少特征底色/固定标记")
    frames = frames[first_marked:]
    ts = ts[first_marked:]
    flags = [s[0] for s in samples[first_marked:]]
    nums = [s[1] for s in samples[first_marked:]]

    # 每个 a 必须在下个键前匹配到一个独立的新切换帧，不可复用。
    used = -1
    cur_flag = flags[0]

    def match_toggle(send_idx, next_idx):
        nonlocal used, cur_flag
        send_ns = sends[send_idx][1]
        next_ns = sends[next_idx][1]
        want = 1 - cur_flag
        for j in range(used + 1, len(ts)):
            if ts[j] < send_ns:
                continue
            if ts[j] >= next_ns:
                break
            if flags[j] == want:
                used = j
                cur_flag = want
                return j
        die(f"按键 a（第 {send_idx} 个键）未在下个键前找到唯一的黑白切换帧")

    idle_idx = list(range(IDLE_N))
    moving_idx = list(range(IDLE_N + 1, 2 * IDLE_N + 1))
    idle_frames = [match_toggle(i, i + 1) for i in idle_idx]
    moving_frames = [match_toggle(i, i + 1) for i in moving_idx]

    t_s = sends[IDLE_N][1]
    t_d = sends[2 * IDLE_N + 1][1]
    hit = next((i for i in range(len(ts)) if ts[i] >= t_s and nums[i] > 0), None)
    if hit is None:
        die("发送 s 后未解到滚动帧")
    if ts[hit] >= sends[IDLE_N + 1][1]:
        die("发送 s 后 0.75s 内未解到滚动帧")
    scroll_start_ms = (ts[hit] - t_s) / 1e6

    uniq = []
    last = None
    for i in range(hit, len(ts)):
        if ts[i] <= t_d and nums[i] > 0 and nums[i] != last:
            uniq.append(i)
            last = nums[i]
    if len(uniq) < 2:
        die("滚动阶段的独立帧不足")
    fps = (len(uniq) - 1) / ((ts[uniq[-1]] - ts[uniq[0]]) / 1e9)

    d_us = done["cpu1"]["usage_usec"] - done["cpu0"]["usage_usec"]
    dt_us = (done["t_cpu1"] - done["t_cpu0"]) / 1000.0
    if d_us < 0 or dt_us <= 0:
        die("cgroup cpu.stat 采样无效")
    cpu = d_us / dt_us * 100.0

    def diff_ms(later, earlier):
        return (later - earlier) / 1e6

    idle_key = [diff_ms(ts[j], sends[i][1]) for i, j in zip(idle_idx, idle_frames)]
    moving_key = [diff_ms(ts[j], sends[i][1]) for i, j in zip(moving_idx, moving_frames)]
    idle_input = [diff_ms(app_ns[i], sends[i][1]) for i in idle_idx]
    moving_input = [diff_ms(app_ns[i], sends[i][1]) for i in moving_idx]
    idle_render = [diff_ms(ts[j], app_ns[i]) for i, j in zip(idle_idx, idle_frames)]
    moving_render = [diff_ms(ts[j], app_ns[i]) for i, j in zip(moving_idx, moving_frames)]
    median = statistics.median

    def fmt(values):
        return ",".join(f"{x:.1f}" for x in values)

    print(
        f"OK link={link} port={port} display={key_w}x{key_h} "
        f"h264_offset={off} frames={len(frames)} bytes={done['bytes']} "
        f"idle_key_ms={median(idle_key):.1f} idle_input_ms={median(idle_input):.1f} "
        f"idle_render_ms={median(idle_render):.1f} idle_samples=[{fmt(idle_key)}] "
        f"moving_key_ms={median(moving_key):.1f} moving_input_ms={median(moving_input):.1f} "
        f"moving_render_ms={median(moving_render):.1f} moving_samples=[{fmt(moving_key)}] "
        f"scroll_start_ms={scroll_start_ms:.1f} scroll_fps={fps:.1f} scroll_cpu={cpu:.1f}% "
        f"keys=ok(a={2 * IDLE_N},s=1,d=1) first_key_ms={diff_ms(done['first_key_ns'], done['t_conn']):.1f} "
        f"duration_s={done['duration_ns'] / 1e9:.1f} (压缩帧到达时间，不含浏览器解码显示)"
    )
    return 0


ORCH = r'''
import base64
import json
import os
import pwd
import queue
import re
import select
import signal
import socket
import struct
import subprocess
import sys
import threading
import time

PORT = __PORT__
SCROLL = base64.b64decode("__SCROLL__")
NOW = time.monotonic_ns
MAX_BYTES = 48 << 20
HARD_NS = 25_000_000_000
IDLE_N = 10


def emit(obj):
    data = b"E" + json.dumps(obj, separators=(",", ":")).encode() + b"\n"
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def fail(msg):
    emit({"error": msg})
    sys.exit(1)


def main():
    if pwd.getpwuid(os.getuid()).pw_name != "abc" or socket.gethostname() != "stillbay-wbqa":
        fail("要求 abc 用户且 hostname=stillbay-wbqa")

    # 只看 ESTABLISHED（state 01），避开 TIME-WAIT；拒绝已有 3000/3199 外部客户端。
    for path in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            rows = open(path).read().splitlines()[1:]
        except OSError:
            continue
        for row in rows:
            cols = row.split()
            if len(cols) > 3 and cols[3] == "01":
                lp = int(cols[1].rsplit(":", 1)[1], 16)
                rp = int(cols[2].rsplit(":", 1)[1], 16)
                if lp in (3000, 3199) or rp in (3000, 3199):
                    fail(f"已有 3000/3199 ESTAB 连接: {lp}->{rp}")

    try:
        pids = subprocess.check_output(
            ["pgrep", "-u", "abc", "-x", "gnome-shell"], text=True
        ).split()
    except subprocess.CalledProcessError:
        pids = []
    if len(pids) != 1:
        fail(f"abc 的 gnome-shell 必须恰好一个，实际 {len(pids)} 个")

    envmap = {}
    for kv in open(f"/proc/{pids[0]}/environ", "rb").read().split(b"\0"):
        if b"=" in kv:
            k, v = kv.split(b"=", 1)
            envmap[k.decode(errors="replace")] = v.decode(errors="surrogateescape")
    bus = envmap.get("DBUS_SESSION_BUS_ADDRESS", "")
    if not (bus.startswith("unix:") and not any(ch.isspace() for ch in bus)):
        fail("无法从 gnome-shell 精确取得 DBUS_SESSION_BUS_ADDRESS")

    xenv = dict(os.environ, DISPLAY=":1", XAUTHORITY="/config/.XDG/Xauthority")
    try:
        W, H = map(int, subprocess.check_output(
            ["xdotool", "getdisplaygeometry"], env=xenv, text=True
        ).split())
    except Exception as e:
        fail(f"xdotool getdisplaygeometry 失败: {e}")
    if W < 640 or H < 200:
        fail(f"屏幕尺寸不足: {W}x{H}")

    cenv = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": "/config",
        "USER": "abc",
        "LOGNAME": "abc",
        "LANG": "C.UTF-8",
        "XDG_RUNTIME_DIR": "/config/.XDG",
        "WAYLAND_DISPLAY": "wayland-gnome",
        "DBUS_SESSION_BUS_ADDRESS": bus,
        "XDG_CURRENT_DESKTOP": "GNOME",
        "GDK_BACKEND": "wayland",
        "GSK_RENDERER": envmap.get("GSK_RENDERER", "cairo"),
        "LIBGL_ALWAYS_SOFTWARE": envmap.get("LIBGL_ALWAYS_SOFTWARE", "1"),
        "NO_AT_BRIDGE": "1",
    }
    ws = None
    child = None

    def cleanup():
        if ws is not None:
            try:
                ws.close()
            except Exception:
                pass
        if child is not None and child.poll() is None:
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(child.pid, sig)
                except OSError:
                    pass
                try:
                    child.wait(timeout=1)
                    break
                except subprocess.TimeoutExpired:
                    pass

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda *_: sys.exit(1))
    t0 = NOW()
    try:
        child = subprocess.Popen(
            ["/usr/bin/python3", "-I", "-u", "-"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            env=cenv,
            start_new_session=True,
        )
        child.stdin.write(SCROLL)
        child.stdin.close()
        app_lines = queue.Queue()

        def read_app():
            for raw in child.stdout:
                app_lines.put(raw.decode("utf-8", "replace").strip())
            app_lines.put("__EOF__")

        threading.Thread(target=read_app, daemon=True).start()
        st = {"ready": False, "abort": None, "eof": False}
        app_keys = []
        sends = []
        frames = []
        got = 0
        first_key = None
        h264_off = None

        def poll():
            while True:
                try:
                    line = app_lines.get_nowait()
                except queue.Empty:
                    return
                if line == "__EOF__":
                    st["eof"] = True
                elif line == "READY":
                    st["ready"] = True
                elif line.startswith("ABORT"):
                    st["abort"] = line
                elif line.startswith("KEY "):
                    _, k, ns = line.split()
                    app_keys.append((k, int(ns)))

        def alive():
            poll()
            if st["abort"]:
                raise RuntimeError(f"GTK 窗口失焦中止: {st['abort']}")
            if st["eof"] or child.poll() is not None:
                raise RuntimeError("GTK 应用提前退出")

        ready_end = NOW() + 10_000_000_000
        while not st["ready"]:
            alive()
            if NOW() > ready_end:
                raise RuntimeError("等待自建 GTK 窗口获得焦点超时（未发送任何按键）")
            time.sleep(0.02)

        def cpu_stat():
            for path in ("/sys/fs/cgroup/cpu.stat", "/sys/fs/cgroup/cpu,cpuacct/cpu.stat"):
                try:
                    stat = {}
                    for line in open(path):
                        parts = line.split()
                        if len(parts) == 2 and parts[1].isdigit():
                            stat[parts[0]] = int(parts[1])
                    if "usage_usec" in stat:
                        return stat
                except OSError:
                    pass
            raise RuntimeError("无法读取 cgroup cpu.stat 的 usage_usec")

        ws = WS(f"ws://127.0.0.1:{PORT}/api/websockets")
        ws.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        t_conn = NOW()
        settings = {
            "displayId": "primary",
            "encoder": "h264enc",
            "video_crf": 20,
            "video_fullcolor": False,
            "framerate": 60,
            "scaling_dpi": 96,
            "initialClientWidth": W,
            "initialClientHeight": H,
        }
        ws.send("SETTINGS," + json.dumps(settings, separators=(",", ":")))
        hard = t0 + HARD_NS

        def on_msg(kind, data, rx):
            nonlocal got, first_key, h264_off
            if kind != 2:
                return
            got += len(data)
            if got > MAX_BYTES:
                raise RuntimeError(f"encoded 数据超过字节上限 {MAX_BYTES}")
            if len(data) >= 4 and data[0] == 4:
                fid = (data[2] << 8) | data[3]
                ws.send(f"CLIENT_FRAME_ACK {fid} 0 {time.time() * 1000:.4f} {got}")
                if len(data) > 12:
                    if first_key is None:
                        if (data[1] & 15) != 1:
                            return
                        m = re.search(rb"\x00\x00(?:\x00)?\x01", data[12:])
                        if not m:
                            raise RuntimeError("首个 H264 关键帧未找到 Annex B 起始码")
                        h264_off, first_key = 12 + m.start(), rx
                    frames.append((rx, fid, data))

        def pump(until):
            while True:
                alive()
                now = NOW()
                if now >= until:
                    return
                if now > hard:
                    raise RuntimeError("超过总运行时长上限")
                if not ws.rest:
                    wait = min(0.05, max(0.0, (until - now) / 1e9))
                    if not select.select([ws.sock], [], [], wait)[0]:
                        continue
                # 整帧可读或 ws.rest 已有缓存时才调用；deadline 用总上限，绝不半帧重试。
                kind, data = ws.recv(deadline=hard / 1e9)
                on_msg(kind, data, NOW())

        key_end = min(t_conn + 15_000_000_000, hard)
        while first_key is None:
            if NOW() > key_end:
                raise RuntimeError("15s 内未收到 H264 关键帧；请经原 X11 链路检查 GNOME Portal 授权")
            pump(NOW() + 20_000_000)

        def send_key(k):
            alive()
            t = NOW()
            n = ord(k)
            ws.send(f"kd,{n}")
            ws.send(f"ku,{n}")
            sends.append([k, t])
            return t

        pump(first_key + 1_200_000_000)
        t = first_key + 1_200_000_000
        for _ in range(IDLE_N):
            t += 250_000_000
            pump(t)
            send_key("a")
        pump(t + 300_000_000)

        t_cpu0 = NOW()
        cpu0 = cpu_stat()
        t_s = send_key("s")
        for i in range(IDLE_N):
            pump(t_s + 750_000_000 + i * 350_000_000)
            send_key("a")
        pump(t_s + 5_000_000_000)
        t_cpu1 = NOW()
        cpu1 = cpu_stat()
        t_d = send_key("d")
        pump(t_d + 500_000_000)
        wait_end = NOW() + 1_000_000_000
        while not any(k == "d" for k, _ in app_keys) and NOW() < wait_end:
            pump(NOW() + 20_000_000)
        alive()

        counts = {k: sum(1 for x, _ in app_keys if x == k) for k in "asd"}
        if counts != {"a": 2 * IDLE_N, "s": 1, "d": 1}:
            raise RuntimeError(
                f"键盘输入未全部送达: a={counts['a']}/{2 * IDLE_N} s={counts['s']}/1 d={counts['d']}/1"
            )
        buf = sys.stdout.buffer
        for rx, fid, data in frames:
            buf.write(b"F" + struct.pack(">QHI", rx, fid, len(data)) + data)
        buf.flush()
        emit({
            "done": True,
            "port": PORT,
            "width": W,
            "height": H,
            "h264_offset": h264_off,
            "first_key_ns": first_key,
            "t_conn": t_conn,
            "t_s": t_s,
            "t_d": t_d,
            "t_cpu0": t_cpu0,
            "t_cpu1": t_cpu1,
            "cpu0": cpu0,
            "cpu1": cpu1,
            "sends": sends,
            "app_keys": app_keys,
            "bytes": got,
            "frames": len(frames),
            "duration_ns": NOW() - t0,
        })
    except SystemExit:
        raise
    except Exception as e:
        fail(str(e))
    finally:
        cleanup()


main()
'''

if __name__ == "__main__":
    sys.exit(main())
