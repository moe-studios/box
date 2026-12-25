#!/bin/sh
# The release job embeds its tag and the SHA-256 of each executable.
(
    set -eu
    fail() { printf '%s\n' "$*" >&2; exit 1; }
    case $(uname -s) in
        Linux) os=linux ;;
        Darwin) os=macos ;;
        *) fail 'Expected Linux or macOS.' ;;
    esac
    case $(uname -m) in
        x86_64|amd64) arch=x86_64 ;;
        arm64|aarch64) arch=aarch64 ;;
        *) fail 'Expected x86_64 or ARM64.' ;;
    esac
    if [ "$os" = macos ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || :)" = 1 ]; then
        arch=aarch64
    fi
    name="desuwa-box-$os-$arch"
    case "$name" in
        desuwa-box-linux-x86_64) expected='@linux-x86_64@' ;;
        desuwa-box-linux-aarch64) expected='@linux-aarch64@' ;;
        desuwa-box-macos-x86_64) expected='@macos-x86_64@' ;;
        desuwa-box-macos-aarch64) expected='@macos-aarch64@' ;;
    esac
    base='https://github.com/moe-studios/box/releases/download/@tag@'
    dir="${HOME:?}/.local/bin"
    mkdir -p "$dir"
    tmp=$(mktemp "$dir/.desuwa-box.XXXXXXXX")
    trap 'rm -f "$tmp"' EXIT
    trap 'exit 1' HUP INT TERM
    curl --proto '=https' --retry 3 -fsSL "$base/$name" -o "$tmp"
    if command -v sha256sum >/dev/null; then
        digest=$(sha256sum < "$tmp")
    else
        digest=$(shasum -a 256 < "$tmp")
    fi
    [ "${digest%% *}" = "$expected" ] || fail 'Checksum mismatch. Nothing installed.'
    chmod 755 "$tmp"
    [ ! -d "$dir/desuwa-box" ] || fail 'Destination is a directory.'
    mv -f "$tmp" "$dir/desuwa-box"
    printf 'Installed %s at %s/desuwa-box\n' '@tag@' "$dir"
    case ":$PATH:" in
        *":$dir:"*) echo 'Run: desuwa-box login' ;;
        *) echo 'Run: ~/.local/bin/desuwa-box login'
           echo 'To use the short command, add this to your shell profile: export PATH="$HOME/.local/bin:$PATH"' ;;
    esac
)
