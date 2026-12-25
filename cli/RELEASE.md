Upload from Linux, macOS and Windows, including headless servers. Each platform has x86_64 and ARM64 executables. Browser pairing grants seven days of upload access; `desuwa-box logout` revokes it. Windows protects saved sessions with user-scoped DPAPI.

## Install the latest CLI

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

The installers verify the downloaded executable against an embedded SHA-256 before replacing it. No admin rights needed. On Unix, add `~/.local/bin` to PATH if needed. For manual installation, download your executable below, check `SHA256SUMS` and rename it to `desuwa-box` (`desuwa-box.exe` on Windows).

Start with `desuwa-box login` or `desuwa-box login --no-browser`, then `desuwa-box photo.jpg`.
