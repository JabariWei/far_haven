//! Authentication store supporting first-run self-chosen password (PBKDF2-HMAC-SHA256)
//! stored in `.goldcage-auth.json`, with full backward compatibility for `GOLDCAGE_TOKEN`.

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use subtle::ConstantTimeEq;

pub const DEFAULT_AUTH_FILE: &str = ".goldcage-auth.json";
const ALGORITHM: &str = "pbkdf2-sha256";
const DEFAULT_ITERATIONS: u32 = 120_000;
const SALT_LEN: usize = 16;
const HASH_LEN: usize = 32;
const MIN_PASSWORD_CHARS: usize = 6;
const MAX_PASSWORD_CHARS: usize = 128;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PasswordRecord {
    pub version: u32,
    pub algorithm: String,
    pub iterations: u32,
    pub salt: String,
    pub hash: String,
}

enum AuthMode {
    EnvToken(String),
    PasswordFile {
        path: PathBuf,
        record: Mutex<Option<PasswordRecord>>,
    },
}

pub struct AuthStore {
    mode: AuthMode,
}

impl AuthStore {
    pub fn load(path: PathBuf, env_token: Option<String>) -> Result<Self, String> {
        if let Some(tok) = env_token {
            if !(32..=256).contains(&tok.len()) || !tok.bytes().all(|b| b.is_ascii_graphic()) {
                return Err("GOLDCAGE_TOKEN 需要 32–256 位可见 ASCII 字符".into());
            }
            return Ok(Self {
                mode: AuthMode::EnvToken(tok),
            });
        }
        let record = load_record_file(&path)?;
        Ok(Self {
            mode: AuthMode::PasswordFile {
                path,
                record: Mutex::new(record),
            },
        })
    }

    pub fn is_initialized(&self) -> bool {
        match &self.mode {
            AuthMode::EnvToken(_) => true,
            AuthMode::PasswordFile { record, .. } => record.lock().unwrap().is_some(),
        }
    }

    #[cfg(test)]
    pub fn is_env_token(&self) -> bool {
        matches!(self.mode, AuthMode::EnvToken(_))
    }

    pub fn setup_password(&self, password: &str) -> Result<(), (StatusCode, &'static str)> {
        let AuthMode::PasswordFile { path, record } = &self.mode else {
            return Err((StatusCode::CONFLICT, "当前使用环境变量密钥，无需设置密码"));
        };
        validate_new_password(password)?;
        let mut guard = record.lock().unwrap();
        if guard.is_some() {
            return Err((StatusCode::CONFLICT, "密码已设置，请直接登录"));
        }
        let salt: [u8; SALT_LEN] = rand::random();
        let derived = pbkdf2_hmac_sha256(password.as_bytes(), &salt, DEFAULT_ITERATIONS);
        let new_rec = PasswordRecord {
            version: 1,
            algorithm: ALGORITHM.to_string(),
            iterations: DEFAULT_ITERATIONS,
            salt: hex_encode(&salt),
            hash: hex_encode(&derived),
        };
        write_record_atomic(path, &new_rec)
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "无法保存登录密码"))?;
        *guard = Some(new_rec);
        Ok(())
    }

    pub fn verify(&self, secret: &str) -> Result<(), (StatusCode, &'static str)> {
        match &self.mode {
            AuthMode::EnvToken(tok) => {
                if bool::from(tok.as_bytes().ct_eq(secret.as_bytes())) {
                    Ok(())
                } else {
                    Err((StatusCode::UNAUTHORIZED, "密码不正确"))
                }
            }
            AuthMode::PasswordFile { record, .. } => {
                let rec = record
                    .lock()
                    .unwrap()
                    .clone()
                    .ok_or((StatusCode::CONFLICT, "请先设置登录密码"))?;
                let salt = hex_decode(&rec.salt)
                    .ok_or((StatusCode::INTERNAL_SERVER_ERROR, "密码记录已损坏"))?;
                let expected = hex_decode(&rec.hash)
                    .ok_or((StatusCode::INTERNAL_SERVER_ERROR, "密码记录已损坏"))?;
                if expected.len() != HASH_LEN || rec.iterations == 0 {
                    return Err((StatusCode::INTERNAL_SERVER_ERROR, "密码记录已损坏"));
                }
                let actual = pbkdf2_hmac_sha256(secret.as_bytes(), &salt, rec.iterations);
                if bool::from(actual.ct_eq(expected.as_slice())) {
                    Ok(())
                } else {
                    Err((StatusCode::UNAUTHORIZED, "密码不正确"))
                }
            }
        }
    }
}

pub fn default_auth_path() -> PathBuf {
    std::env::var_os("GOLDCAGE_AUTH_FILE")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_AUTH_FILE))
}

fn validate_new_password(password: &str) -> Result<(), (StatusCode, &'static str)> {
    let count = password.chars().count();
    if count < MIN_PASSWORD_CHARS {
        return Err((StatusCode::BAD_REQUEST, "密码长度至少需要 6 位"));
    }
    if count > MAX_PASSWORD_CHARS {
        return Err((StatusCode::BAD_REQUEST, "密码长度不能超过 128 位"));
    }
    if password.trim().is_empty() {
        return Err((StatusCode::BAD_REQUEST, "密码不能全为空白"));
    }
    if password.chars().any(char::is_control) {
        return Err((StatusCode::BAD_REQUEST, "密码不能包含控制字符"));
    }
    Ok(())
}

fn load_record_file(path: &Path) -> Result<Option<PasswordRecord>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("无法读取认证文件：{e}")),
    };
    if meta.file_type().is_symlink() {
        return Err("认证文件不能是符号链接".into());
    }
    if !meta.file_type().is_file() {
        return Err("认证路径不是普通文件".into());
    }
    let bytes = fs::read(path).map_err(|e| format!("无法读取认证文件：{e}"))?;
    let rec: PasswordRecord =
        serde_json::from_slice(&bytes).map_err(|_| "认证文件格式无效，可用 reset-password 重置".to_string())?;
    if rec.version != 1
        || rec.algorithm != ALGORITHM
        || rec.iterations == 0
        || rec.iterations > 2_000_000
        || hex_decode(&rec.salt).is_none_or(|s| s.len() < 8)
        || hex_decode(&rec.hash).is_none_or(|h| h.len() != HASH_LEN)
    {
        return Err("认证文件内容无效，可用 reset-password 重置".into());
    }
    Ok(Some(rec))
}

fn write_record_atomic(path: &Path, rec: &PasswordRecord) -> std::io::Result<()> {
    if let Ok(meta) = fs::symlink_metadata(path)
        && meta.file_type().is_symlink()
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "refusing to overwrite symlink",
        ));
    }
    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    fs::create_dir_all(parent)?;
    let bytes = serde_json::to_vec_pretty(rec)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o600))?;
    }
    tmp.write_all(&bytes)?;
    tmp.write_all(b"\n")?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

pub fn reset_auth_file(path: &Path) -> Result<bool, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("无法访问认证文件：{e}")),
    };
    if meta.file_type().is_symlink() {
        return Err("拒绝删除符号链接".into());
    }
    if !meta.file_type().is_file() {
        return Err("目标路径不是普通文件".into());
    }
    fs::remove_file(path).map_err(|e| format!("无法删除认证文件：{e}"))?;
    Ok(true)
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if s.is_empty() || s.len() % 2 != 0 {
        return None;
    }
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let val = |b: u8| match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    };
    for pair in bytes.chunks_exact(2) {
        out.push((val(pair[0])? << 4) | val(pair[1])?);
    }
    Some(out)
}

// --- Pure-Rust SHA-256 (FIPS 180-4) ---
const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64) * 8;
    let mut buf = Vec::with_capacity(((data.len() + 9 + 63) / 64) * 64);
    buf.extend_from_slice(data);
    buf.push(0x80);
    while buf.len() % 64 != 56 {
        buf.push(0);
    }
    buf.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in buf.chunks_exact(64) {
        for (i, slot) in w.iter_mut().take(16).enumerate() {
            *slot = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K256[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256(key);
        k_block[..32].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(msg);
    let inner_hash = sha256(&inner);

    let mut outer = [0u8; 96];
    outer[..64].copy_from_slice(&opad);
    outer[64..].copy_from_slice(&inner_hash);
    sha256(&outer)
}

fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut first = Vec::with_capacity(salt.len() + 4);
    first.extend_from_slice(salt);
    first.extend_from_slice(&1u32.to_be_bytes());
    let mut u = hmac_sha256(password, &first);
    let mut dk = u;
    for _ in 1..iterations {
        u = hmac_sha256(password, &u);
        for (dst, src) in dk.iter_mut().zip(u.iter()) {
            *dst ^= *src;
        }
    }
    dk
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_and_pbkdf2_match_standard_vectors() {
        assert_eq!(
            hex_encode(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        // RFC 7914 / standard PBKDF2-HMAC-SHA256 vector: ("password", "salt", c=1, dkLen=32)
        assert_eq!(
            hex_encode(&pbkdf2_hmac_sha256(b"password", b"salt", 1)),
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b"
        );
    }

    #[test]
    fn setup_persists_verifies_and_rejects_duplicate() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("auth.json");
        let store = AuthStore::load(path.clone(), None).unwrap();
        assert!(!store.is_initialized());
        assert_eq!(store.verify("123456").unwrap_err().0, StatusCode::CONFLICT);
        assert_eq!(store.setup_password("12345").unwrap_err().0, StatusCode::BAD_REQUEST);
        assert_eq!(store.setup_password("      ").unwrap_err().0, StatusCode::BAD_REQUEST);
        assert_eq!(store.setup_password("abc\n123").unwrap_err().0, StatusCode::BAD_REQUEST);

        store.setup_password("远栖密码123").unwrap();
        assert!(store.is_initialized());
        assert_eq!(store.setup_password("other123").unwrap_err().0, StatusCode::CONFLICT);
        assert!(store.verify("远栖密码123").is_ok());
        assert_eq!(store.verify("wrong").unwrap_err().0, StatusCode::UNAUTHORIZED);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Reload from disk and verify persisted hash.
        let reloaded = AuthStore::load(path.clone(), None).unwrap();
        assert!(reloaded.is_initialized());
        assert!(reloaded.verify("远栖密码123").is_ok());
        assert_eq!(reloaded.verify("wrong").unwrap_err().0, StatusCode::UNAUTHORIZED);

        // Reset removes file cleanly.
        assert!(reset_auth_file(&path).unwrap());
        assert!(!reset_auth_file(&path).unwrap());
        assert!(!AuthStore::load(path, None).unwrap().is_initialized());
    }

    #[test]
    fn env_token_stays_compatible() {
        let dir = tempfile::tempdir().unwrap();
        let tok = "a".repeat(32);
        let store = AuthStore::load(dir.path().join("unused.json"), Some(tok.clone())).unwrap();
        assert!(store.is_initialized());
        assert!(store.is_env_token());
        assert_eq!(store.setup_password("abcdef").unwrap_err().0, StatusCode::CONFLICT);
        assert!(store.verify(&tok).is_ok());
        assert_eq!(store.verify("nope").unwrap_err().0, StatusCode::UNAUTHORIZED);
    }
}
