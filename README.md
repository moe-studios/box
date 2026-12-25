# Desuwa Box

One-file temporary shares at https://box.desuwa.moe. Drop, paste or pick one file, then copy the link. Keep that page open if you want to delete a file early: there is no upload history. Anyone holding the URL can download the original bytes and see the original filename. Links do not remove copies already downloaded.

## Install the CLI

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

Each installer checks the executable’s SHA-256 before installation. [Manual downloads](https://github.com/moe-studios/box/releases/latest) · [CLI documentation](cli/README.md)

## Terminal uploads

See [the Rust CLI](cli/README.md). `desuwa-box login` opens `/device` or prints instructions for another browser. Browser login returns to that fixed path using the signed OIDC flow. Pairing needs a signed-in, same-origin form submission and a separate terminal proof within 10 minutes. Conditional R2 writes make approval and exchange single-use. The private `device/` prefix is outside the public file namespace and holds hashed credentials, deadlines and (after approval) account subjects. The Worker checks each bearer against R2, allows upload operations only and removes the record on CLI logout. Expired records are rejected immediately and swept after a grace period. Seven-day CLI grants are independent of browser logout; there is no refresh token.

## Boundaries

- Desuwa OIDC authorization code + S256 PKCE, `openid` only. Public first-party client `desuwa-box`, exact callback `https://box.desuwa.moe/auth/callback`, no refresh token. A 12-hour signed, host-only cookie authorizes uploads and owner deletion. Signing out clears the Box cookie, not the identity provider session.
- Up to **10 GiB** per file. The browser starts a multipart upload with `POST /api/start`, the byte count (`X-Size`), URL-encoded `X-Filename` and `X-Expiry` (`1h`, `6h`, `1d`, `3d`, `7d`). A same-origin signed-in session is required throughout. Rate limit: 20 upload starts per account per minute per Cloudflare location, not a global storage quota.
- The Worker binds the random key, upload ID, owner and size to a signed 12-hour ticket. `POST /api/part` issues a 15-minute presigned R2 PUT for one part and its exact length. The browser sends 32 MiB slices directly to R2, four at a time, with up to three retries per failed part. `POST /api/complete` requires the ordered ETags; expiry starts when the object is completed. Keep the tab open: retries do not resume across reloads or expired login sessions. Failed uploads attempt `/api/abort`; R2 cleans up abandoned multipart uploads. The legacy raw `POST /api/upload` endpoint remains capped at 95 MiB and handles empty files.
- 128 random bits per key, with a short alphanumeric extension when available. Private R2 object metadata includes the encoded original name, owner subject and lifetime. No end-to-end encryption. Filenames containing control, bidi-override or path characters are rejected. Public GET and HEAD preserve UTF-8 `filename*`, disable caching and check server time before serving. Append `?download=1` to force a download.
- Inline previews require a supported extension and matching first bytes, never the uploader's MIME type. Supported raster images: JPEG, PNG/APNG, GIF, WebP, BMP and AVIF. Media: MP4/M4V, WebM, MP3, M4A, WAV, FLAC, Ogg and Opus, subject to browser codec support. TXT, LOG and MD with a UTF-8 text prefix display as plain text only. HTML, SVG, XML, scripts, PDFs, archives, other unknown formats and failed checks stay attachments. This is format detection, not malware scanning. All file responses use `nosniff` and a sandboxed CSP. Single byte ranges support media seeking. `DELETE /api/<key>` requires the original uploader.
- Cron lists the dedicated bucket every five minutes and deletes expired objects in batches. An R2 seven-day lifecycle rule is the fallback. Expiration blocks new requests; ongoing downloads are not revoked.

## Operation

Node 24+, `npm ci`, `npm test`, `npm run check`, `npx wrangler deploy --dry-run`. Tests use an ephemeral local R2 namespace. For local HTTPS use `npm run dev -- --local-protocol https`; OIDC and mutation origins are pinned to production. Never use production secrets locally.

Deploy with `npm run deploy` from a clean checkout. Prerequisites: proxied `box.desuwa.moe` DNS, the OIDC client above, private `desuwa-box` R2 bucket with public domains disabled and seven-day expiration rule, and a high-entropy Worker secret `SESSION_KEY`. Set Worker secret `R2_SIGNER` to JSON containing `accessKeyId` and `secretAccessKey` for an R2 object read/write token restricted to this bucket. Apply `npx wrangler r2 bucket cors set desuwa-box --file cors.json` on initial setup and verify only the Box origin may PUT and read ETag. Keep the incomplete multipart abort lifecycle rule enabled. The account-specific S3 endpoint in `src/multipart.ts` is also the CSP upload destination. For initial deployment supply a protected temporary JSON secrets file with `--secrets-file`; remove it afterward. Never configure cache overrides on the route. Verify the version, route, private bucket, cron and secret name after deployment. Test a uniquely named non-sensitive upload, compare the public download bytes and suggested filename in a signed-out browser, delete it and verify 404.

## Releases

Push a signed `box-vX.Y.Z` or `cli-vX.Y.Z` tag to run [Release](.github/workflows/release.yml). Update `RELEASE.md` or `cli/RELEASE.md` first. CLI tags must match `cli/Cargo.toml` and `Cargo.lock`. The CLI owns GitHub's Latest link. Box releases test and package the Worker separately; deployment remains manual.
