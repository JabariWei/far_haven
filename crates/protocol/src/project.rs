use crate::{
    MAX_COMMIT_MESSAGE_BYTES, MAX_TEXT_BYTES,
    path::{allowed_preview_port, valid_preview_http_path, valid_relative, valid_version},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", deny_unknown_fields)]
pub enum ProjectRequest {
    #[serde(rename = "list")]
    List { path: String },
    #[serde(rename = "read")]
    Read { path: String },
    #[serde(rename = "write")]
    Write {
        path: String,
        text: String,
        version: String,
    },
    #[serde(rename = "create")]
    Create { path: String },
    #[serde(rename = "mkdir")]
    Mkdir { path: String },
    #[serde(rename = "rename")]
    Rename { path: String, to: String },
    #[serde(rename = "delete")]
    Delete { path: String, version: String },
    #[serde(rename = "git_status")]
    GitStatus { root: String },
    #[serde(rename = "git_diff")]
    GitDiff {
        root: String,
        path: String,
        staged: bool,
    },
    #[serde(rename = "git_stage")]
    GitStage { root: String, path: String },
    #[serde(rename = "git_unstage")]
    GitUnstage { root: String, path: String },
    #[serde(rename = "git_commit")]
    GitCommit { root: String, message: String },
    #[serde(rename = "preview_file")]
    PreviewFile { path: String },
    #[serde(rename = "preview_http")]
    PreviewHttp { port: u16, path: String },
}

impl ProjectRequest {
    pub fn parse(body: &[u8]) -> Result<Self, &'static str> {
        let request: Self = serde_json::from_slice(body).map_err(|_| "请求格式无效")?;
        request.validate()?;
        Ok(request)
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        match self {
            Self::List { path } => {
                if !valid_relative(path, true) {
                    return Err("路径无效");
                }
            }
            Self::Read { path }
            | Self::Create { path }
            | Self::Mkdir { path }
            | Self::PreviewFile { path } => {
                if !valid_relative(path, false) {
                    return Err("路径无效");
                }
            }
            Self::Write {
                path,
                text,
                version,
            } => {
                if !valid_relative(path, false) {
                    return Err("路径无效");
                }
                if text.len() > MAX_TEXT_BYTES || text.as_bytes().contains(&0) {
                    return Err("文件内容无效");
                }
                if !valid_version(version, false) {
                    return Err("版本号无效");
                }
            }
            Self::Rename { path, to } => {
                if !valid_relative(path, false) || !valid_relative(to, false) {
                    return Err("路径无效");
                }
            }
            Self::Delete { path, version } => {
                if !valid_relative(path, false) {
                    return Err("路径无效");
                }
                if !valid_version(version, true) {
                    return Err("版本号无效");
                }
            }
            Self::GitStatus { root } => {
                if !valid_relative(root, true) {
                    return Err("路径无效");
                }
            }
            Self::GitDiff { root, path, .. }
            | Self::GitStage { root, path }
            | Self::GitUnstage { root, path } => {
                if !valid_relative(root, true) || !valid_relative(path, false) {
                    return Err("路径无效");
                }
            }
            Self::GitCommit { root, message } => {
                if !valid_relative(root, true) {
                    return Err("路径无效");
                }
                let trimmed = message.trim();
                if trimmed.is_empty()
                    || trimmed.len() > MAX_COMMIT_MESSAGE_BYTES
                    || trimmed.chars().any(|c| c.is_control() && c != '\n' && c != '\t')
                {
                    return Err("提交说明无效");
                }
            }
            Self::PreviewHttp { port, path } => {
                if !allowed_preview_port(*port) {
                    return Err("预览端口不允许");
                }
                if !valid_preview_http_path(path) {
                    return Err("路径无效");
                }
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectEnvelopeReq {
    pub id: u64,
    pub req: ProjectRequest,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectEnvelopeRes {
    pub id: u64,
    pub res: Value,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_all_thirteen_operations() {
        let ver = "a".repeat(64);
        let cases = [
            json!({"op": "list", "path": ""}),
            json!({"op": "read", "path": "a/b.txt"}),
            json!({"op": "write", "path": "a.txt", "text": "hello", "version": ver}),
            json!({"op": "create", "path": "new.txt"}),
            json!({"op": "mkdir", "path": "dir"}),
            json!({"op": "rename", "path": "a.txt", "to": "b.txt"}),
            json!({"op": "delete", "path": "dir", "version": ""}),
            json!({"op": "git_status", "root": ""}),
            json!({"op": "git_diff", "root": "", "path": "a.txt", "staged": false}),
            json!({"op": "git_stage", "root": "sub", "path": "a.txt"}),
            json!({"op": "git_unstage", "root": "sub", "path": "a.txt"}),
            json!({"op": "git_commit", "root": "sub", "message": "feat: add commit"}),
            json!({"op": "preview_file", "path": "index.html"}),
            json!({"op": "preview_http", "port": 5173, "path": "/"}),
        ];
        for case in cases {
            let bytes = serde_json::to_vec(&case).unwrap();
            let parsed = ProjectRequest::parse(&bytes).unwrap();
            assert_eq!(serde_json::to_value(parsed).unwrap(), case);
        }
        assert!(ProjectRequest::parse(br#"{"op":"git_commit","root":"","message":"   "}"#).is_err());
        assert!(ProjectRequest::parse(br#"{"op":"git_commit","root":"","message":"bad\u0000msg"}"#).is_err());
        assert!(ProjectRequest::parse(br#"{"op":"preview_http","port":3000,"path":"/"}"#).is_err());
        assert!(ProjectRequest::parse(br#"{"op":"read","path":".GIT/config"}"#).is_err());
        assert!(ProjectRequest::parse(br#"{"op":"list","path":"","extra":1}"#).is_err());
    }
}
