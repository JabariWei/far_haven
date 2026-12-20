"""Container path mapping, mount discovery and bounded permission repair."""

import os
import re
import stat
import sys


def absolute(path):
    if not path.startswith("/") or any(c in path for c in "\r\n"):
        raise ValueError(f"invalid absolute path: {path!r}")
    return os.path.normpath("/" + path.lstrip("/"))


def mapping(value):
    local, sep, remote = value.partition("=/")
    if not sep:
        raise ValueError(f"invalid mapping: {value!r}")
    local, remote = absolute(local), absolute("/" + remote)
    if "/" in (local, remote):
        raise ValueError("cannot share a filesystem root")
    return local, remote


def match(path, pairs):
    candidates = ((src, dst) for src, dst in pairs
                  if path == src or path.startswith(src + "/"))
    return max(candidates, key=lambda pair: len(pair[0]), default=(None, None))


def translate(path, pairs):
    src, dst = match(path, pairs)
    if src:
        return dst + path[len(src):]
    return None


def mounts(lines):
    def decode(field):
        return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), field)

    for line in lines:
        fields = line.split()
        root, target = map(decode, fields[3:5])
        source = decode(fields[fields.index("-", 6) + 2])
        if source.startswith("/run/host_mark/"):
            root = source[len("/run/host_mark"):] + root
        if root.startswith("/host_mnt/"):
            root = root[len("/host_mnt"):]
        if target == "/skills" or target.startswith("/workspace/"):
            if root == "/" or root.startswith(("/docker/", "/var/lib/docker/", "/volumes/")):
                yield target, None  # 占位卷优先于旧的 HOST_*_DIR
            else:
                yield target, absolute(root)


def discover(manual, mounted):
    pairs = dict(map(mapping, manual))
    for target, key in (("/skills", "SKILLS"), ("/workspace/Desktop", "DESKTOP"),
                        ("/workspace/Downloads", "DOWNLOADS"), ("/workspace/code", "CODE")):
        source = mounted.get(target, os.environ.get(f"HOST_{key}_DIR"))
        if target not in pairs and source and os.path.isdir(target):
            pairs[target] = mapping(target + "=" + source)[1]
    for local, remote in pairs.items():
        print(f"{local}={remote}")


# 从 / 逐层用描述符打开，检查后不重新按路径 chmod，避免跟随被换掉的链接。
OPEN = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


def repair(fd, device, path, roots):
    info = os.fstat(fd)
    if info.st_dev != device:
        raise ValueError("refusing to cross a filesystem boundary")
    if stat.S_ISDIR(info.st_mode):
        for name in os.listdir(fd):
            child_path = os.path.join(path, name)
            if child_path in roots:
                continue
            mode = os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode
            if not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
                continue
            child = os.open(name, OPEN, dir_fd=fd)
            try:
                repair(child, device, child_path, roots)
            finally:
                os.close(child)
    elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("refusing special file or hard link")
    if info.st_mode & (stat.S_ISUID | stat.S_ISGID):
        raise ValueError("refusing set-id permissions")
    os.fchmod(fd, stat.S_IMODE(info.st_mode) | stat.S_IWGRP)


def fixperms(path, pairs):
    target = absolute(os.path.abspath(path))
    root, _ = match(target, pairs)
    if not root or target == root or ".." in path.split("/"):
        raise ValueError("choose a file or subdirectory inside a share")
    fd = os.open("/", OPEN | os.O_DIRECTORY)
    try:
        for component in root.strip("/").split("/"):
            new = os.open(component, OPEN | os.O_DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = new
        device = os.fstat(fd).st_dev
        for component in target[len(root) + 1:].split("/"):
            new = os.open(component, OPEN, dir_fd=fd)
            os.close(fd)
            fd = new
        repair(fd, device, target, {local for local, _ in pairs})
    finally:
        os.close(fd)


def main(op, *args):
    if op == "discover":
        try:
            with open("/proc/self/mountinfo") as entries:
                mounted = dict(mounts(entries))
        except FileNotFoundError:
            mounted = {}
        discover(args, mounted)
        return
    path, home, share, *extra = args
    if not path or "\n" in path or "\r" in path:
        raise ValueError("empty or multiline path")
    pairs = list(map(mapping, extra))
    home = absolute(home)
    if share:
        pairs.append(mapping(share + "=" + home))
    reverse = [(dst, src) for src, dst in pairs]
    if op == "fix":
        fixperms(path, pairs)
        return
    if op == "reverse":
        result = translate(absolute(path), reverse)
    else:
        physical = absolute(os.path.realpath(path))
        result = translate(physical, pairs)
        if not result and op == "host" and os.path.isabs(path):
            # 已经是宿主机路径时不要在容器中解析宿主机的符号链接。
            native = absolute(path)
            if home != os.environ["HOME"] and home != "/":
                reverse.append((home, home))
            if not match(native, pairs)[0] and match(native, reverse)[0]:
                result = native
    if not result:
        sys.exit(1)
    print(result)


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (ValueError, OSError) as error:
        sys.exit(f"hostrun: {error}")
