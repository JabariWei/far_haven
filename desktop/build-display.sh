#!/bin/bash
# Build only Mutter 51.2's standalone Devkit (GPL-2.0-or-later).
# Include its sources and the build recipe alongside the modified executable.
set -euo pipefail
cd "$(dirname "$0")"
tar czf display-source.tar.gz COPYING build-display.sh native-cursor.patch mdk data/dbus-interfaces
# Use the outer X cursor so Selkies can send it independently of video.
git apply native-cursor.patch
cd mdk

# Constrain both the shared-memory and DMA-BUF maxFramerate ranges. The
# separate 0/1 framerate means variable delivery: idle desktops stay idle.
test "$(grep -Fc 'min_framerate = SPA_FRACTION (0, 1);' mdk-stream.c)" = 2
sed -i 's/min_framerate = SPA_FRACTION (0, 1);/min_framerate = SPA_FRACTION (60, 1);/' mdk-stream.c

printf '%s\n' '#define VERSION "51.2"' '#define GETTEXT_PACKAGE "mutter"' > config.h
glib-compile-resources mutter-devkit.gresource.xml --generate-source --target=mdk-resources.c
for spec in RemoteDesktop:remote-desktop ScreenCast:screen-cast Devkit:devkit; do
  gdbus-codegen --interface-prefix org.gnome.Mutter. --c-namespace MdkDBus \
    --generate-c-code "mdk-dbus-${spec#*:}" "../data/dbus-interfaces/org.gnome.Mutter.${spec%:*}.xml"
done
gcc -O2 -I. -I.. -D_GNU_SOURCE -DG_LOG_DOMAIN='"mdk"' -o ../mutter-devkit ./*.c \
  $(pkg-config --cflags --libs gio-unix-2.0 gmodule-no-export-2.0 gtk4 libadwaita-1 libpipewire-0.3 libdrm libei-1.0 xkbcommon) -lm
