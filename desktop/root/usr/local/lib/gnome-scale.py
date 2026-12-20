"""Restore the requested HiDPI scale when Selkies resizes the virtual monitor."""
from gi.repository import Gio, GLib

name = "org.gnome.Mutter.DisplayConfig"
display = Gio.DBusProxy.new_for_bus_sync(
    Gio.BusType.SESSION, Gio.DBusProxyFlags.NONE, None, name,
    "/org/gnome/Mutter/DisplayConfig", name, None,
)


def scale():
    try:
        serial, monitors, logical, _ = display.GetCurrentState()
        if len(monitors) != 1 or len(logical) != 1 or logical[0][2] == 2:
            return
        spec, modes, _ = monitors[0]
        current = next((m for m in modes if m[-1].get("is-current")), None)
        if not spec[0].startswith("Meta-") or not current or 2 not in current[5]:
            return
        # Temporary only: never save a browser window's size in monitors.xml.
        layout = [(0, 0, 2.0, 0, True, [(spec[0], current[0], {})])]
        display.ApplyMonitorsConfig("(uua(iiduba(ssa{sv}))a{sv})", serial, 1, layout, {})
    except GLib.Error as error:
        # A newer resize can invalidate the serial. Its signal triggers another read.
        print(f"GNOME display scale: {error}", flush=True)


def changed(proxy, owner, signal, parameters):
    if signal == "MonitorsChanged":
        scale()


display.connect("g-signal", changed)
scale()
GLib.MainLoop().run()
