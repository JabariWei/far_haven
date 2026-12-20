#[cfg(unix)]
#[test]
fn management_http_ws_project_pool_and_cli() {
    let server_bin = std::path::PathBuf::from(env!("CARGO_BIN_EXE_goldcage-server"));
    let agent_bin = server_bin
        .parent()
        .expect("server bin parent")
        .join("goldcage-agent");
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .expect("workspace root");
    assert!(
        agent_bin.is_file(),
        "build goldcage-agent first (`cargo build --workspace --bins --offline`): {}",
        agent_bin.display()
    );
    let status = std::process::Command::new("python3")
        .current_dir(workspace_root)
        .args([
            "-B",
            "tests/server.py",
            server_bin.to_str().unwrap(),
            agent_bin.to_str().unwrap(),
        ])
        .status()
        .expect("Python 3 is required for the offline Docker fixture");
    assert!(status.success());
}
