//! POSIX descriptor-pinned, symlink-safe filesystem primitives shared by project & chat modules.

use std::ffi::CString;
use std::io;
use std::mem::MaybeUninit;
use std::os::unix::io::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::path::Path;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StatSig {
    pub dev: u64,
    pub ino: u64,
    pub size: u64,
    pub mode: u32,
    pub uid: u32,
    pub nlink: u64,
    pub mtime_sec: i64,
    pub mtime_nsec: i64,
    pub ctime_sec: i64,
    pub ctime_nsec: i64,
}

impl StatSig {
    fn from_stat(st: &libc::stat) -> Self {
        Self {
            dev: st.st_dev as u64,
            ino: st.st_ino as u64,
            size: st.st_size as u64,
            mode: st.st_mode as u32,
            uid: st.st_uid as u32,
            nlink: st.st_nlink as u64,
            mtime_sec: st.st_mtime as i64,
            mtime_nsec: st.st_mtime_nsec as i64,
            ctime_sec: st.st_ctime as i64,
            ctime_nsec: st.st_ctime_nsec as i64,
        }
    }

    pub fn is_dir(&self) -> bool {
        (self.mode & libc::S_IFMT as u32) == libc::S_IFDIR as u32
    }

    pub fn is_reg(&self) -> bool {
        (self.mode & libc::S_IFMT as u32) == libc::S_IFREG as u32
    }

    pub fn is_symlink(&self) -> bool {
        (self.mode & libc::S_IFMT as u32) == libc::S_IFLNK as u32
    }

    pub fn same_version(&self, other: &Self) -> bool {
        self.dev == other.dev
            && self.ino == other.ino
            && self.size == other.size
            && self.mtime_sec == other.mtime_sec
            && self.mtime_nsec == other.mtime_nsec
            && self.ctime_sec == other.ctime_sec
            && self.ctime_nsec == other.ctime_nsec
    }
}

pub fn cstr(name: &str) -> io::Result<CString> {
    CString::new(name).map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))
}

pub fn open_dir_path(path: &Path, follow_root: bool) -> io::Result<OwnedFd> {
    let s = path
        .to_str()
        .ok_or_else(|| io::Error::from_raw_os_error(libc::EINVAL))?;
    let cs = cstr(s)?;
    let mut flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC;
    if !follow_root {
        flags |= libc::O_NOFOLLOW;
    }
    let fd = unsafe { libc::open(cs.as_ptr(), flags) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

pub fn open_root() -> io::Result<OwnedFd> {
    open_dir_path(Path::new("."), true)
}

pub fn open_dir_at(dir_fd: RawFd, name: &str) -> io::Result<OwnedFd> {
    let cs = cstr(name)?;
    let flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let fd = unsafe { libc::openat(dir_fd, cs.as_ptr(), flags) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

pub fn open_parent_dir(root_fd: RawFd, parts: &[&str]) -> io::Result<OwnedFd> {
    let mut cur = dup_fd(root_fd)?;
    if parts.len() > 1 {
        for part in &parts[..parts.len() - 1] {
            cur = open_dir_at(cur.as_raw_fd(), part)?;
        }
    }
    Ok(cur)
}

pub fn open_target_dir(root_fd: RawFd, parts: &[&str]) -> io::Result<OwnedFd> {
    let mut cur = dup_fd(root_fd)?;
    for part in parts {
        cur = open_dir_at(cur.as_raw_fd(), part)?;
    }
    Ok(cur)
}

pub fn dup_fd(fd: RawFd) -> io::Result<OwnedFd> {
    let new_fd = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    if new_fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(new_fd) })
}

pub fn fstat_fd(fd: RawFd) -> io::Result<StatSig> {
    let mut st = MaybeUninit::<libc::stat>::uninit();
    if unsafe { libc::fstat(fd, st.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let st = unsafe { st.assume_init() };
    Ok(StatSig::from_stat(&st))
}

pub fn lstat_at(dir_fd: RawFd, name: &str) -> io::Result<StatSig> {
    let cs = cstr(name)?;
    let mut st = MaybeUninit::<libc::stat>::uninit();
    if unsafe { libc::fstatat(dir_fd, cs.as_ptr(), st.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) }
        != 0
    {
        return Err(io::Error::last_os_error());
    }
    let st = unsafe { st.assume_init() };
    Ok(StatSig::from_stat(&st))
}

/// Opens a regular file inside `dir_fd` without following symlinks or blocking on FIFOs.
pub fn open_regular_at(dir_fd: RawFd, name: &str) -> io::Result<(OwnedFd, StatSig)> {
    let pre = lstat_at(dir_fd, name)?;
    if pre.is_symlink() {
        return Err(io::Error::from_raw_os_error(libc::ELOOP));
    }
    if pre.is_dir() {
        return Err(io::Error::from_raw_os_error(libc::EISDIR));
    }
    if !pre.is_reg() {
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    }
    let cs = cstr(name)?;
    let flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
    let fd = unsafe { libc::openat(dir_fd, cs.as_ptr(), flags) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let owned = unsafe { OwnedFd::from_raw_fd(fd) };
    let post = fstat_fd(owned.as_raw_fd())?;
    if !post.is_reg() {
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    }
    if pre.dev != post.dev || pre.ino != post.ino {
        return Err(io::Error::from_raw_os_error(libc::EAGAIN));
    }
    Ok((owned, post))
}

pub fn read_fd_limited(fd: RawFd, limit: usize) -> io::Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let want = buf.len().min(limit.saturating_sub(out.len()) + 1);
        let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), want) };
        if n < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(err);
        }
        if n == 0 {
            break;
        }
        let n = n as usize;
        if out.len() + n > limit {
            return Err(io::Error::from_raw_os_error(libc::EFBIG));
        }
        out.extend_from_slice(&buf[..n]);
    }
    Ok(out)
}

pub fn write_all_fd(fd: RawFd, mut data: &[u8]) -> io::Result<()> {
    while !data.is_empty() {
        let n = unsafe { libc::write(fd, data.as_ptr().cast(), data.len()) };
        if n < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(err);
        }
        data = &data[n as usize..];
    }
    Ok(())
}

pub fn create_exclusive_at(dir_fd: RawFd, name: &str, mode: u32) -> io::Result<OwnedFd> {
    let cs = cstr(name)?;
    let flags = libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let fd = unsafe { libc::openat(dir_fd, cs.as_ptr(), flags, mode as libc::c_uint) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

pub fn unlink_at(dir_fd: RawFd, name: &str, remove_dir: bool) -> io::Result<()> {
    let cs = cstr(name)?;
    let flags = if remove_dir { libc::AT_REMOVEDIR } else { 0 };
    if unsafe { libc::unlinkat(dir_fd, cs.as_ptr(), flags) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn mkdir_at(dir_fd: RawFd, name: &str, mode: u32) -> io::Result<()> {
    let cs = cstr(name)?;
    if unsafe { libc::mkdirat(dir_fd, cs.as_ptr(), mode as libc::mode_t) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn try_flock_exclusive(fd: RawFd) -> io::Result<bool> {
    let rc = unsafe { libc::flock(fd, libc::LOCK_EX | libc::LOCK_NB) };
    if rc == 0 {
        return Ok(true);
    }
    let err = io::Error::last_os_error();
    if err.kind() == io::ErrorKind::WouldBlock {
        return Ok(false);
    }
    Err(err)
}

pub fn flock_exclusive_blocking(fd: RawFd) -> io::Result<()> {
    loop {
        if unsafe { libc::flock(fd, libc::LOCK_EX) } == 0 {
            return Ok(());
        }
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::Interrupted {
            return Err(err);
        }
    }
}

pub fn flock_unlock(fd: RawFd) {
    unsafe {
        libc::flock(fd, libc::LOCK_UN);
    }
}

pub fn lock_exclusive_timeout(fd: RawFd, timeout: Duration) -> io::Result<bool> {
    let deadline = Instant::now() + timeout;
    loop {
        if try_flock_exclusive(fd)? {
            return Ok(true);
        }
        if Instant::now() >= deadline {
            return Ok(false);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub fn random_hex16() -> String {
    format!("{:032x}", rand::random::<u128>())
}

pub fn fsync_fd(fd: RawFd) -> io::Result<()> {
    if unsafe { libc::fsync(fd) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Atomically writes `data` into `dir_fd/name`, preserving `mode` and ensuring `expected` did not change.
pub fn atomic_replace_at(
    dir_fd: RawFd,
    name: &str,
    data: &[u8],
    mode: u32,
    expected: Option<StatSig>,
) -> io::Result<()> {
    let tmp_name = format!(".tmp-{}-{}", std::process::id(), random_hex16());
    let tmp_fd = create_exclusive_at(dir_fd, &tmp_name, mode & 0o777)?;
    let write_res = (|| {
        write_all_fd(tmp_fd.as_raw_fd(), data)?;
        if unsafe { libc::fchmod(tmp_fd.as_raw_fd(), (mode & 0o777) as libc::mode_t) } != 0 {
            return Err(io::Error::last_os_error());
        }
        fsync_fd(tmp_fd.as_raw_fd())?;
        if let Some(exp) = expected {
            let cur = lstat_at(dir_fd, name)?;
            if !cur.is_reg() || !cur.same_version(&exp) {
                return Err(io::Error::from_raw_os_error(libc::EAGAIN));
            }
        }
        let src = cstr(&tmp_name)?;
        let dst = cstr(name)?;
        if unsafe { libc::renameat(dir_fd, src.as_ptr(), dir_fd, dst.as_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    })();
    if write_res.is_err() {
        let _ = unlink_at(dir_fd, &tmp_name, false);
    }
    write_res
}

/// Rename without replacing an existing target.
pub fn rename_noreplace_at(
    src_dir: RawFd,
    src_name: &str,
    dst_dir: RawFd,
    dst_name: &str,
    is_dir: bool,
) -> io::Result<()> {
    let src = cstr(src_name)?;
    let dst = cstr(dst_name)?;

    #[cfg(target_os = "linux")]
    {
        const RENAME_NOREPLACE: libc::c_uint = 1;
        let rc = unsafe {
            libc::syscall(
                libc::SYS_renameat2,
                src_dir,
                src.as_ptr(),
                dst_dir,
                dst.as_ptr(),
                RENAME_NOREPLACE,
            )
        };
        if rc == 0 {
            return Ok(());
        }
        let err = io::Error::last_os_error();
        if !matches!(
            err.raw_os_error(),
            Some(libc::ENOSYS | libc::EINVAL | libc::ENOTSUP | libc::EOPNOTSUPP)
        ) {
            return Err(err);
        }
    }

    #[cfg(target_os = "macos")]
    {
        const RENAME_EXCL: libc::c_uint = 0x0000_0004;
        let rc = unsafe {
            libc::renameatx_np(
                src_dir,
                src.as_ptr(),
                dst_dir,
                dst.as_ptr(),
                RENAME_EXCL,
            )
        };
        if rc == 0 {
            return Ok(());
        }
        let err = io::Error::last_os_error();
        if !matches!(
            err.raw_os_error(),
            Some(libc::ENOSYS | libc::EINVAL | libc::ENOTSUP | libc::EOPNOTSUPP)
        ) {
            return Err(err);
        }
    }

    if is_dir {
        return Err(io::Error::from_raw_os_error(libc::ENOTSUP));
    }
    if unsafe { libc::linkat(src_dir, src.as_ptr(), dst_dir, dst.as_ptr(), 0) } != 0 {
        return Err(io::Error::last_os_error());
    }
    if unsafe { libc::unlinkat(src_dir, src.as_ptr(), 0) } != 0 {
        let err = io::Error::last_os_error();
        let _ = unsafe { libc::unlinkat(dst_dir, dst.as_ptr(), 0) };
        return Err(err);
    }
    Ok(())
}

pub fn list_dir_names(dir_fd: RawFd) -> io::Result<Vec<(String, StatSig)>> {
    let dup = dup_fd(dir_fd)?;
    let raw = dup.as_raw_fd();
    let dirp = unsafe { libc::fdopendir(raw) };
    if dirp.is_null() {
        return Err(io::Error::last_os_error());
    }
    // Ownership transferred to fdopendir.
    std::mem::forget(dup);
    let mut entries = Vec::new();
    loop {
        unsafe {
            *errno_ptr() = 0;
        }
        let dent = unsafe { libc::readdir(dirp) };
        if dent.is_null() {
            let err = unsafe { *errno_ptr() };
            unsafe {
                libc::closedir(dirp);
            }
            if err != 0 {
                return Err(io::Error::from_raw_os_error(err));
            }
            break;
        }
        let name_c = unsafe { std::ffi::CStr::from_ptr((*dent).d_name.as_ptr()) };
        let Ok(name) = name_c.to_str() else {
            continue;
        };
        if name == "." || name == ".." {
            continue;
        }
        if let Ok(st) = lstat_at(raw, name) {
            entries.push((name.to_string(), st));
        }
    }
    Ok(entries)
}

#[cfg(target_os = "linux")]
unsafe fn errno_ptr() -> *mut libc::c_int {
    unsafe { libc::__errno_location() }
}

#[cfg(target_os = "macos")]
unsafe fn errno_ptr() -> *mut libc::c_int {
    unsafe { libc::__error() }
}

pub fn dir_is_empty(dir_fd: RawFd) -> io::Result<bool> {
    let dup = dup_fd(dir_fd)?;
    let raw = dup.as_raw_fd();
    let dirp = unsafe { libc::fdopendir(raw) };
    if dirp.is_null() {
        return Err(io::Error::last_os_error());
    }
    std::mem::forget(dup);
    let mut empty = true;
    loop {
        let dent = unsafe { libc::readdir(dirp) };
        if dent.is_null() {
            break;
        }
        let name_c = unsafe { std::ffi::CStr::from_ptr((*dent).d_name.as_ptr()) };
        let bytes = name_c.to_bytes();
        if bytes != b"." && bytes != b".." {
            empty = false;
            break;
        }
    }
    unsafe {
        libc::closedir(dirp);
    }
    Ok(empty)
}

pub fn set_nonblocking(fd: RawFd, nb: bool) -> io::Result<()> {
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 {
        return Err(io::Error::last_os_error());
    }
    let next = if nb {
        flags | libc::O_NONBLOCK
    } else {
        flags & !libc::O_NONBLOCK
    };
    if unsafe { libc::fcntl(fd, libc::F_SETFL, next) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn set_cloexec(fd: RawFd) {
    unsafe {
        libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
    }
}
