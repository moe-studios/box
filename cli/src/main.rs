use clap::Parser;
use std::path::PathBuf;

/// Upload files to box.desuwa.moe. Anyone with a link can read the file and its name.
#[derive(Parser)]
#[command(
    version,
    subcommand_negates_reqs = true,
    args_conflicts_with_subcommands = true,
    after_help = "Run desuwa-box login first. On servers, use desuwa-box login --no-browser."
)]
struct Args {
    #[command(subcommand)]
    command: Option<Action>,
    /// How long each public link stays valid
    #[arg(short, long, default_value="1d", value_parser=["1h","6h","1d","3d","7d"])]
    expires: String,
    /// Files to share (10 GiB each); prints one URL per line
    #[arg(required = true)]
    files: Vec<PathBuf>,
}
use anyhow::{Context, Result, bail, ensure};
use std::{
    env,
    io::{self, IsTerminal},
};
#[derive(clap::Subcommand)]
enum Action {
    /// Authorize this machine for seven days using any browser
    Login {
        /// Print the URL and code without opening a local browser
        #[arg(long)]
        no_browser: bool,
    },
    /// Revoke and remove the saved session
    Logout,
}
mod device;
fn session() -> Result<String> {
    if let Ok(raw) = env::var("BOX_SESSION") {
        let token = raw.trim().strip_prefix("__Host-box=").unwrap_or(raw.trim());
        ensure!(
            !token.is_empty()
                && token
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
            "Expected a __Host-box value in BOX_SESSION"
        );
        return Ok(format!("__Host-box={token}"));
    }
    device::load(&device::path()?)
}
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::Value;
use std::{fs::File, io::Read, path::Path, thread, time::Duration};
const BOX: &str = "https://box.desuwa.moe";
const STORAGE: &str =
    "https://f97093bac8d84a0eb995c9c7f40bf984.r2.cloudflarestorage.com/desuwa-box/";
struct Client {
    http: ureq::Agent,
    credential: String,
    api: String,
    storage: String,
}
fn check(result: std::result::Result<ureq::Response, ureq::Error>) -> Result<ureq::Response> {
    match result {
        Ok(r) if (200..300).contains(&r.status()) => Ok(r),
        Ok(_) => bail!("unexpected redirect"),
        Err(ureq::Error::Status(401, _)) => {
            bail!("HTTP 401: run desuwa-box login again (or refresh BOX_SESSION if set)")
        }
        Err(ureq::Error::Status(429, _)) => bail!("HTTP 429: wait one minute before retrying"),
        Err(ureq::Error::Status(n, _)) => bail!("HTTP {n}"),
        Err(ureq::Error::Transport(e)) => bail!("network error: {:?}", e.kind()),
    }
}
fn retry<T>(mut f: impl FnMut() -> Result<T>) -> Result<T> {
    for delay in [1, 2, 4] {
        match f() {
            Ok(v) => return Ok(v),
            Err(e) if e.to_string().starts_with("HTTP 4") => return Err(e),
            Err(_) => thread::sleep(Duration::from_secs(delay)),
        }
    }
    f()
}
impl Client {
    fn new(credential: String) -> Self {
        Self {
            http: ureq::AgentBuilder::new()
                .redirects(0)
                .timeout_connect(Duration::from_secs(15))
                .timeout(Duration::from_secs(900))
                .build(),
            credential,
            api: BOX.into(),
            storage: STORAGE.into(),
        }
    }
    fn post(&self, action: &str) -> ureq::Request {
        let req = self
            .http
            .post(&format!("{}/api/{action}", self.api))
            .set("Origin", BOX)
            .timeout(Duration::from_secs(60));
        if self.credential.is_empty() {
            req
        } else if self.credential.starts_with("Bearer ") {
            req.set("Authorization", &self.credential)
        } else {
            req.set("Cookie", &self.credential)
        }
    }
    fn upload(&self, path: &Path, expiry: &str) -> Result<String> {
        ensure!(path.is_file(), "expected a regular file");
        let mut file = File::open(path)?;
        let size = file.metadata()?.len();
        ensure!(size <= 10 * 1024u64.pow(3), "file exceeds 10 GiB");
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .context("expected a UTF-8 filename")?;
        let start = self
            .post(if size == 0 { "upload" } else { "start" })
            .set(
                "X-Filename",
                &utf8_percent_encode(name, NON_ALPHANUMERIC).to_string(),
            )
            .set("X-Expiry", expiry)
            .set("X-Size", &size.to_string())
            .set("Content-Length", "0");
        let reply: Value = check(start.send_bytes(&[]))?.into_json()?;
        let share = if size == 0 {
            reply
        } else {
            let ticket = reply["ticket"].as_str().context("missing upload ticket")?;
            let result = self.multipart(&mut file, size, &reply, ticket);
            if result.is_err() {
                let _ = self.post("abort").set("X-Ticket", ticket).call();
            }
            result?
        };
        let url = share["url"].as_str().context("missing link")?;
        ensure!(
            url.starts_with("https://box.desuwa.moe/") && !url.chars().any(char::is_control),
            "unexpected share URL"
        );
        Ok(url.to_owned())
    }
    fn multipart(&self, file: &mut File, size: u64, start: &Value, ticket: &str) -> Result<Value> {
        let chunk = start["partSize"].as_u64().context("missing part size")?;
        ensure!(
            (1..=32 * 1024 * 1024).contains(&chunk) && size.div_ceil(chunk) <= 10000,
            "invalid part size"
        );
        let mut buf = vec![0; size.min(chunk) as usize];
        let mut tags = Vec::new();
        let count = size.div_ceil(chunk);
        for n in 1..=count {
            let len = chunk.min(size - (n - 1) * chunk) as usize;
            file.read_exact(&mut buf[..len])?;
            let tag = retry(|| {
                let info: Value = check(
                    self.post("part")
                        .set("X-Ticket", ticket)
                        .set("X-Part", &n.to_string())
                        .call(),
                )?
                .into_json()?;
                let url = info["url"].as_str().context("missing part URL")?;
                ensure!(url.starts_with(&self.storage), "unexpected storage host");
                // Never forward the Box session or ticket to storage.
                let res = check(self.http.put(url).send_bytes(&buf[..len]))?;
                Ok(res
                    .header("etag")
                    .map(|s| s.trim_matches('"'))
                    .filter(|s| !s.is_empty())
                    .context("missing ETag")?
                    .to_string())
            })
            .with_context(|| format!("part {n}/{count}"))?;
            tags.push(tag);
            if io::stderr().is_terminal() {
                eprint!("\rUploaded part {n}/{count}");
            }
        }
        if io::stderr().is_terminal() {
            eprintln!();
        }
        retry(|| {
            Ok(check(
                self.post("complete")
                    .set("X-Ticket", ticket)
                    .send_json(&tags),
            )?
            .into_json()?)
        })
    }
}
#[test]
#[ignore = "run via node tests/worker.mjs with Node 24+ and Worker dependencies installed"]
fn worker_roundtrip() -> Result<()> {
    let mut client = Client::new(String::new());
    client.api = env::var("TEST_ORIGIN")?;
    client.storage = format!("{}/desuwa-box/", client.api);
    let session = PathBuf::from(env::var("TEST_SESSION")?);
    device::login(&mut client, &session, true)?;
    client.credential = device::load(&session)?;
    for path in env::split_paths(&env::var_os("TEST_FILES").context("missing fixtures")?) {
        let url = client.upload(Path::new(&path), "1h")?;
        let mut res = client
            .http
            .get(&url.replacen(BOX, &client.api, 1))
            .call()?
            .into_reader();
        let mut data = Vec::new();
        res.read_to_end(&mut data)?;
        ensure!(data == std::fs::read(path)?, "download mismatch");
    }
    device::logout(&mut client, &session)?;
    ensure!(!session.exists(), "logout left credentials");
    Ok(())
}
fn main() -> Result<()> {
    let args = Args::parse();
    match args.command {
        Some(Action::Login { no_browser }) => {
            return device::login(
                &mut Client::new(String::new()),
                &device::path()?,
                no_browser,
            );
        }
        Some(Action::Logout) => {
            return device::logout(&mut Client::new(String::new()), &device::path()?);
        }
        None => {}
    }
    let client = Client::new(session()?);
    for path in args.files {
        println!(
            "{}",
            client
                .upload(&path, &args.expires)
                .with_context(|| format!("uploading {path:?}"))?
        );
    }
    Ok(())
}
