# desuwa-box

Upload temporary public shares to https://box.desuwa.moe. Anyone with the URL can read the original file and filename. There is no upload history. Save the printed link.

## Install or upgrade

**Linux** (x86_64 or ARM64)

```sh
curl -fsSL https://github.com/moe-studios/box/releases/latest/download/install.sh | sh
```

**macOS** (Intel or Apple Silicon)

```sh
curl -fsSL https://github.com/moe-studios/box/releases/latest/download/install.sh | sh
```

**Windows** (x64 or ARM64, PowerShell)

```powershell
iex (New-Object Net.WebClient).DownloadString('https://github.com/moe-studios/box/releases/latest/download/install.ps1')
```

These commands download and run release scripts. Review the [templates](install/) or use the [manual downloads](https://github.com/moe-studios/box/releases/latest) if you prefer. The scripts check the executable against a SHA-256 digest embedded at release time before installing it. Linux and macOS use `~/.local/bin`; add it to your PATH if necessary. Windows uses `%LOCALAPPDATA%\Programs\desuwa-box` and adds it to your user PATH. No administrator privileges required.

To build from source with stable Rust, run `cargo install --locked --path .` from this directory.

## Usage

```sh
desuwa-box login              # desktop
# Or: desuwa-box login --no-browser   # SSH, server, or another device
desuwa-box photo.jpg
desuwa-box -e 6h "video clip.mp4" notes.txt
desuwa-box logout
```

Open https://box.desuwa.moe/device on any device, sign in and enter the code shown in your own terminal. Approve within 10 minutes. The CLI polls over outbound HTTPS; it never listens on a port. Desktop login opens the default browser on macOS and Windows, or uses `xdg-open` on Linux when a display is available. Never approve codes from someone else.

The CLI saves a separate, upload-only bearer for 7 days. Linux and macOS use `$XDG_CONFIG_HOME/desuwa-box/session` (default `~/.config/desuwa-box/session`, permissions 0600). On Windows, the file is `%LOCALAPPDATA%\desuwa-box\session` and protected with user-scoped DPAPI. `logout` revokes that credential on the server and removes the file; signing out of the website doesn't revoke it. Run `login` again after expiry. For backwards compatibility, an explicit `BOX_SESSION` browser cookie overrides the saved login for uploads; unset it to use device login.

`-e` / `--expires`: `1h`, `6h`, `1d` (default), `3d`, `7d`. Files are processed in order, one link per line on stdout, progress on interactive stderr. Stops on first error; earlier links remain valid. Up to 10 GiB per file, one 32 MiB part in memory at a time, three retries on transient part failures. No cross-run resume. Empty files use the raw upload route.

## Development

- `cargo test --locked` for offline argument and credential checks.
- `cargo test --test usage -- --ignored` checks the live 401 path with an invalid test session.
- In the Box repository with Chromium (`CHROMIUM` overrides `/usr/bin/chromium`), Node 24+ and `npm ci` in the parent directory, run `node tests/worker.mjs` from `cli/`. This runs the actual Worker with local test credentials and ephemeral R2, bridging signed PUTs to the local bucket. It checks native browser approval, session storage and logout, a failed PUT and retry, ordered multipart completion, empty uploads, original filenames and downloaded bytes. It does not validate production R2 signatures.