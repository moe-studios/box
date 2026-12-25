use super::{BOX, Client, check};
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;
use std::{
    env, fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
pub fn path() -> Result<PathBuf> {
    let dir = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .context("missing HOME")?;
    Ok(dir.join("desuwa-box/session"))
}
fn valid(s: &str) -> bool {
    s.len() == 56
        && s.as_bytes()[12] == b'.'
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}
pub fn load(path: &Path) -> Result<String> {
    let meta = fs::symlink_metadata(path).context("No saved session. Run desuwa-box login")?;
    ensure!(
        meta.is_file() && meta.permissions().mode() & 0o077 == 0,
        "session must be a private file (chmod 600)"
    );
    let token = fs::read_to_string(path)?;
    ensure!(valid(&token), "Invalid session; run desuwa-box login");
    Ok(format!("Bearer {token}"))
}
pub fn logout(client: &mut Client, path: &Path) -> Result<()> {
    if !path.try_exists()? {
        eprintln!("No saved session.");
        return Ok(());
    }
    client.credential = load(path)?;
    match client.post("device/logout").call() {
        Err(ureq::Error::Status(401, _)) => {}
        r => {
            check(r)?;
        }
    }
    fs::remove_file(path)?;
    client.credential.clear();
    eprintln!("Signed out.");
    Ok(())
}
pub fn login(client: &mut Client, path: &Path, no_browser: bool) -> Result<()> {
    let dir = path.parent().context("invalid config path")?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    ensure!(
        meta.is_dir() && meta.permissions().mode() & 0o077 == 0,
        "private config directory required: chmod 700 {dir:?}"
    );
    let start: Value = check(client.post("device/start").call())?.into_json()?;
    let code = start["code"].as_str().context("missing code")?;
    let secret = start["secret"].as_str().context("missing device proof")?;
    ensure!(
        code.len() == 12
            && code
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()),
        "invalid device code"
    );
    eprintln!(
        "Open {BOX}/device on any device and enter:\n\n    {}-{}-{}\n\nApprove within 10 minutes. Waiting…",
        &code[..4],
        &code[4..8],
        &code[8..]
    );
    if !no_browser && (env::var_os("DISPLAY").is_some() || env::var_os("WAYLAND_DISPLAY").is_some())
    {
        let _ = Command::new("xdg-open")
            .arg(format!("{BOX}/device"))
            .env_remove("BOX_SESSION")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    }
    let deadline = Instant::now() + Duration::from_secs(600);
    while Instant::now() < deadline {
        thread::sleep(Duration::from_secs(5));
        let reply = match client
            .post("device/poll")
            .set("X-Device", code)
            .set("X-Proof", secret)
            .timeout(Duration::from_secs(15))
            .call()
        {
            Ok(r) if r.status() == 202 => continue,
            Err(ureq::Error::Status(410, _)) => break,
            Err(ureq::Error::Transport(_) | ureq::Error::Status(500..=599, _)) => continue,
            other => check(other)?,
        };
        let data: Value = reply.into_json()?;
        let token = data["token"].as_str().context("missing session")?;
        ensure!(
            valid(token) && token.starts_with(code),
            "invalid session response"
        );
        let temp = path.with_extension(format!("tmp-{}", std::process::id()));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temp)?;
        let saved = (|| -> Result<()> {
            file.write_all(token.as_bytes())?;
            file.sync_all()?;
            if path.try_exists()? {
                logout(client, path)?;
            }
            fs::rename(&temp, path)?;
            Ok(())
        })();
        if let Err(e) = saved {
            let _ = fs::remove_file(temp);
            return Err(e);
        }
        eprintln!("Signed in for 7 days. Run desuwa-box logout to revoke access.");
        if env::var_os("BOX_SESSION").is_some() {
            eprintln!("Unset BOX_SESSION to use this login.");
        }
        return Ok(());
    }
    bail!("Pairing expired. Run desuwa-box login again.")
}
