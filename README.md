# Desuwa Box

One-file temporary shares at https://box.desuwa.moe. Drop, paste or pick one file, then copy the link. Keep that page open if you want to delete a file early: there is no upload history. Anyone holding the URL can download the original bytes and see the original filename. Links do not remove copies already downloaded.

## Boundaries

- Desuwa OIDC authorization code + S256 PKCE, `openid` only. Public first-party client `desuwa-box`, exact callback `https://box.desuwa.moe/auth/callback`, no refresh token. A 12-hour signed, host-only cookie authorizes uploads and owner deletion. Signing out clears the Box cookie, not the identity provider session.
- `POST /api/upload` streams the raw file with a known Content-Length (up to 95 MiB), URL-encoded `X-Filename` and `X-Expiry` (`1h`, `6h`, `1d`, `3d`, `7d`). Browser origin required. Rate limit: 20 requests per account per minute per Cloudflare location, not a global storage quota.
- 128 random bits per key, with a short alphanumeric extension when available. Private R2 object metadata includes the encoded original name, owner subject and lifetime. No end-to-end encryption. Filenames containing control, bidi-override or path characters are rejected. Public GET and HEAD preserve UTF-8 `filename*`, disable caching and check server time before serving. Append `?download=1` to force a download.
- Inline previews require a supported extension and matching first bytes, never the uploader's MIME type. Supported raster images: JPEG, PNG/APNG, GIF, WebP, BMP and AVIF. Media: MP4/M4V, WebM, MP3, M4A, WAV, FLAC, Ogg and Opus, subject to browser codec support. TXT, LOG and MD with a UTF-8 text prefix display as plain text only. HTML, SVG, XML, scripts, PDFs, archives, other unknown formats and failed checks stay attachments. This is format detection, not malware scanning. All file responses use `nosniff` and a sandboxed CSP. Single byte ranges support media seeking. `DELETE /api/<key>` requires the original uploader.
- Cron lists the dedicated bucket every five minutes and deletes expired objects in batches. An R2 seven-day lifecycle rule is the fallback. Expiration blocks new requests; ongoing downloads are not revoked.

## Operation

Node 24+, `npm ci`, `npm test`, `npm run check`, `npx wrangler deploy --dry-run`. Tests use an ephemeral local R2 namespace. For local HTTPS use `npm run dev -- --local-protocol https`; OIDC and mutation origins are pinned to production. Never use production secrets locally.

Deploy with `npm run deploy` from a clean checkout. Prerequisites: proxied `box.desuwa.moe` DNS, the OIDC client above, private `desuwa-box` R2 bucket with public domains disabled and seven-day expiration rule, and a high-entropy Worker secret `SESSION_KEY` (OpenBao: `desuwa-box-session-key`). For initial deployment supply a protected temporary JSON secrets file with `--secrets-file`; remove it afterward. Never configure cache overrides on the route. Verify the version, route, private bucket, cron and secret name after deployment. Test a uniquely named non-sensitive upload, compare the public download bytes and suggested filename in a signed-out browser, delete it and verify 404.
