#!/bin/bash
# 桌面会话入口（由 Selkies 以 `bash /defaults/startwm.sh` 启动）。
# 先清掉只给容器初始化和 Selkies 用的环境变量，再启动独立的 GNOME 会话。
# 这样桌面里的程序（包括 Claude）看到的是一个普通桌面的环境，而不是容器的配置参数。
# 清理清单修订：wpfXoXZ_YRPLhypQSd1dVNzS

for v in $(compgen -e); do
  case "$v" in
    # 会话需要：Selkies 的会话总线和输入转发（LD_PRELOAD）
    SELKIES_SESSION_BUS|SELKIES_SESSION_ID) ;;
    # 容器配置、Selkies 画面参数、底座内部变量：桌面程序用不到
    SELKIES_*|BOX_*|HOST_*|TITLE|LSIO_*|S6_*|VIRTUAL_ENV|PUID|PGID|START_DOCKER|DISABLE_DRI3|NVIDIA_*|FAKE_UDEV_LIB)
      unset "$v" ;;
  esac
done

# PATH 里去掉底座内部用的目录
clean=""
IFS=: read -r -a parts <<<"$PATH"
for p in "${parts[@]}"; do
  case "$p" in /lsiopy/bin|/command|"") continue ;; esac
  clean="${clean:+$clean:}$p"
done
export SHELL=/bin/zsh
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$clean"

# 以 1:1 像素转发外层显示器，缩放交给 Mutter。keysync 只适用于 GTK3/X11。
scale=${GDK_SCALE:-1}
unset XCURSOR_THEME QT_QPA_PLATFORMTHEME GDK_SCALE QT_SCALE_FACTOR WAYLAND_DISPLAY
export GTK_IM_MODULE=gtk-im-context-simple
export XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_DESKTOP=gnome XDG_SESSION_TYPE=wayland
export GSK_RENDERER=cairo
if [ ! -e /dev/dri/renderD128 ]; then export LIBGL_ALWAYS_SOFTWARE=1; fi
exec dbus-run-session -- /usr/local/bin/box-gnome "$scale"
