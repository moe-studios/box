use std::process::Command;
#[test]
fn missing_session_never_prints_a_link() {
    let out = Command::new(env!("CARGO_BIN_EXE_desuwa-box"))
        .env("BOX_SESSION", "")
        .arg("Cargo.toml")
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(out.stdout.is_empty());
    assert!(String::from_utf8_lossy(&out.stderr).contains("__Host-box"));
}
#[test]
fn rejects_bad_expiry_before_auth() {
    let out = Command::new(env!("CARGO_BIN_EXE_desuwa-box"))
        .args(["-e", "8d", "Cargo.toml"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("7d"));
}
#[test]
#[ignore = "contacts production with invalid test credentials"]
fn refuses_expired_session() {
    let out = Command::new(env!("CARGO_BIN_EXE_desuwa-box"))
        .env("BOX_SESSION", "invalid.test.session")
        .arg("Cargo.toml")
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(out.stdout.is_empty());
    assert!(!String::from_utf8_lossy(&out.stderr).contains("invalid.test.session"));
    assert!(
        String::from_utf8_lossy(&out.stderr).contains("401"),
        "{:?}",
        out
    );
}
#[test]
fn login_on_a_server() {
    let out = Command::new(env!("CARGO_BIN_EXE_desuwa-box"))
        .args(["login", "--help"])
        .output()
        .unwrap();
    assert!(out.status.success());
    assert!(String::from_utf8_lossy(&out.stdout).contains("--no-browser"));
}
#[test]
fn release_version_matches_manifest() {
    let out = Command::new(env!("CARGO_BIN_EXE_desuwa-box"))
        .arg("--version")
        .output()
        .unwrap();
    assert!(out.status.success());
    assert_eq!(
        String::from_utf8_lossy(&out.stdout).trim(),
        format!("desuwa-box {}", env!("CARGO_PKG_VERSION"))
    );
}
#[test]
fn logout_without_session_is_safe() {
    let tmp = std::env::temp_dir().join(format!("box-test-{}", std::process::id()));
    let out = Command::new(env!("CARGO_BIN_EXE_desuwa-box"))
        .env("XDG_CONFIG_HOME", &tmp)
        .env("LOCALAPPDATA", &tmp)
        .arg("logout")
        .output()
        .unwrap();
    assert!(out.status.success());
    assert!(!tmp.exists());
}
