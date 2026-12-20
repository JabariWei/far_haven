import cairo
import gi
import os
import sys
import time

gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk

TILE_W, TILE_H, STRIP = 1800, 2048, 200
BG = (0.05, 0.18, 0.24)

def emit(line):
    print(line, flush=True)

tile = cairo.ImageSurface(cairo.FORMAT_RGB24, TILE_W, TILE_H)
tc = cairo.Context(tile)
tc.set_source_rgb(*BG)
tc.paint()
tc.set_font_size(20)
for i in range(64):
    tc.move_to(22 + 24 * (i % 7), i * 32 + 23)
    tc.set_source_rgb(0.80, 0.65 + 0.05 * (i % 5), 0.45 + 0.05 * (i % 9))
    tc.show_text(
        f"{i:04}  def virtual_monitor_{i % 8}(display, width, height):  # "
        f"{i**4} {i**7} {i**11} scroll"
    )
tile.flush()

w = Gtk.Window(title="FarHaven QA Perf")
a = Gtk.DrawingArea()
w.set_child(a)
w.fullscreen()
loop = GLib.MainLoop()
st = {"flag": 0, "run": False, "count": 0, "ready": False}

def rect(cr, x, y, width, height, rgb):
    cr.set_source_rgb(*rgb)
    cr.rectangle(x, y, width, height)
    cr.fill()

def draw(area, cr, width, height):
    cr.set_source_rgb(*BG)
    cr.paint()
    cr.save()
    cr.rectangle(0, STRIP, width, height - STRIP)
    cr.clip()
    cr.set_source_surface(tile, 0, STRIP - ((st["count"] * 13) % TILE_H))
    cr.get_source().set_extend(cairo.EXTEND_REPEAT)
    cr.paint()
    cr.restore()
    rect(cr, 0, 0, 160, 160, (st["flag"],) * 3)
    n = st["count"]
    for i in range(10):
        rect(cr, 160 + 32 * i, 0, 32, 160, (((n >> i) & 1),) * 3)
    rect(cr, 480, 0, 96, 160, (0.92, 0.35, 0.05))
    if st["run"]:
        st["count"] = (n + 1) & 1023

def key(ctrl, k, *rest):
    if not st["ready"]:
        return False
    if k == 97:
        st["flag"] ^= 1
        emit(f"KEY a {time.monotonic_ns()}")
        a.queue_draw()
        return True
    if k == 115:
        if not st["run"]:
            st["run"] = True
            st["count"] = 1
            emit(f"KEY s {time.monotonic_ns()}")
            a.queue_draw()
        return True
    if k == 100:
        st["run"] = False
        emit(f"KEY d {time.monotonic_ns()}")
        return True
    return False

def tick(area, clock):
    if st["run"]:
        area.queue_draw()
    return True

def on_active(*_):
    if w.get_property("is-active"):
        if not st["ready"]:
            st["ready"] = True
            emit("READY")
    elif st["ready"]:
        emit("ABORT focus-lost")
        os._exit(2)

w.connect("notify::is-active", on_active)
ctrl = Gtk.EventControllerKey()
ctrl.connect("key-pressed", key)
w.add_controller(ctrl)
a.set_draw_func(draw)
a.add_tick_callback(tick)
w.present()
a.queue_draw()
loop.run()
sys.exit(0)
