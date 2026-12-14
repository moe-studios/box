import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { SignJWT } from "jose";
const origin = "https://box.desuwa.moe";
const SESSION_KEY = randomBytes(48).toString("hex");
const env = {
  SESSION_KEY,
  R2_SIGNER: JSON.stringify({
    accessKeyId: "test",
    secretAccessKey: randomBytes(32).toString("hex"),
  }),
  UPLOADS: { limit: async () => ({ success: true }) },
};
import app from "../src/index.ts";
import { getPlatformProxy } from "wrangler";
const proxy = await getPlatformProxy({ persist: false });
// The Node → workerd proxy loses the stream length. Materialize tiny test fixtures only.
const bucket = proxy.env.FILES;
env.FILES = {
  createMultipartUpload: (...args) => bucket.createMultipartUpload(...args),
  // Live R2 can acknowledge completion without returning the stored metadata.
  resumeMultipartUpload: (...args) => {
    const upload = bucket.resumeMultipartUpload(...args);
    return {
      abort: () => upload.abort(),
      complete: async (parts) => {
        const { key, size } = await upload.complete(parts);
        return { key, size };
      },
    };
  },
  put: async (k, body, opts) =>
    bucket.put(k, await new Response(body).arrayBuffer(), opts),
  get: (k, opts) => bucket.get(k, opts),
  head: (k) => bucket.head(k),
  list: (o) => bucket.list(o),
  delete: (k) => bucket.delete(k),
};
test.after(() => proxy.dispose());
async function upload(name, ttl = "1d", size = 5) {
  return call("/api/upload", {
    method: "POST",
    headers: {
      origin,
      cookie: await session(),
      "X-Filename": encodeURIComponent(name),
      "X-Expiry": ttl,
      "Content-Length": String(size),
    },
    body: "hello",
  });
}
test("public random URL, original UTF-8 attachment, exact bytes, owner-only deletion", async () => {
  const name = `昼寝 100% (cat's).txt`;
  const r = await upload(name);
  assert.equal(r.status, 201);
  const { url, expires } = await r.json();
  assert.match(url, /^https:\/\/box\.desuwa\.moe\/[\w-]{22}\.txt$/);
  const path = new URL(url).pathname;
  assert.ok(Math.abs(expires - Date.now() - 86400000) < 5000);
  const file = await call(path + "?download=1");
  assert.equal(await file.text(), "hello");
  assert.match(file.headers.get("cache-control"), /no-store/);
  const cd = file.headers.get("content-disposition");
  assert.match(cd, /^attachment; filename="[ -~]+"; filename\*=UTF-8''/);
  assert.equal(decodeURIComponent(cd.split("''")[1]), name);
  assert.equal(
    (await call(path + "?download=1", { method: "HEAD" })).headers.get(
      "content-disposition",
    ),
    cd,
  );
  const del = async (sub) =>
    call("/api" + path, {
      method: "DELETE",
      headers: { origin, cookie: await session(sub) },
    });
  assert.equal((await del("other")).status, 404);
  assert.equal((await del("test")).status, 204);
  assert.equal((await call(path)).status, 404);
});
async function share(name, data) {
  const r = await call("/api/upload", {
    method: "POST",
    headers: {
      origin,
      cookie: await session(),
      "X-Expiry": "1d",
      "X-Filename": encodeURIComponent(name),
      "Content-Length": String(Buffer.byteLength(data)),
      "Content-Type": "image/png",
    },
    body: data,
  });
  assert.equal(r.status, 201);
  return new URL((await r.json()).url).pathname;
}
test("inline uses byte signatures and safe types, preserving filename and security headers on GET and HEAD", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=",
    "base64",
  );
  for (const [name, data, type] of [
    ["絵.PNG", png, "image/png"],
    ["hi.txt", "Hello world", "text/plain; charset=utf-8"],
    ["notes.md", "# Hello", "text/plain; charset=utf-8"],
  ]) {
    const path = await share(name, data);
    for (const method of ["GET", "HEAD"]) {
      const r = await call(path, { method });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("content-type"), type);
      assert.ok(r.headers.get("content-disposition").startsWith("inline;"));
      assert.equal(
        decodeURIComponent(r.headers.get("content-disposition").split("''")[1]),
        name,
      );
      assert.equal(r.headers.get("x-content-type-options"), "nosniff");
      assert.match(r.headers.get("content-security-policy"), /sandbox/);
      assert.deepEqual(
        Buffer.from(await r.arrayBuffer()),
        Buffer.from(method === "GET" ? data : ""),
      );
    }
  }
});
test("active, unknown, empty and mislabeled data cannot opt into inline", async () => {
  for (const [name, data] of [
    ["a.html", "hello"],
    ["a.svg", "<svg/>"],
    ["a.pdf", "%PDF-1.4"],
    ["a.js", "alert(1)"],
    ["a.zip", "PK"],
    ["a.png", "<html>"],
    ["a.webp", "RIFFxxxxWAVE"],
    ["a.mp4", "<svg/>"],
    ["a.txt", "\0test"],
    ["a.txt", ""],
    ["a.txt", "<!doctype html>"],
    ["a.bin", "GIF89a"],
  ]) {
    const path = await share(name, data);
    const r = await call(path + "?inline=1");
    assert.equal(r.status, 200, name);
    assert.equal(
      r.headers.get("content-type"),
      "application/octet-stream",
      name,
    );
    assert.match(r.headers.get("content-disposition"), /^attachment;/);
    assert.equal(await r.text(), data);
  }
});
test("media seeks return exact bytes and the same verified type, without exposing expired ranges", async (t) => {
  const bytes = Buffer.concat([
    Buffer.from("000000206674797069736f6d", "hex"),
    randomBytes(1012),
  ]);
  const path = await share("movie.mp4", bytes);
  for (const [range, start, end] of [
    ["bytes=0-1", 0, 1],
    ["bytes=700-", 700, 1023],
    ["bytes=-100", 924, 1023],
    ["bytes=500-9999", 500, 1023],
  ]) {
    const r = await call(path, { headers: { range } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get("accept-ranges"), "bytes");
    const policy = r.headers.get("content-security-policy");
    assert.match(
      policy,
      /sandbox allow-same-origin; media-src https:\/\/box\.desuwa\.moe\//,
    );
    assert.doesNotMatch(policy, /allow-scripts|script-src/);
    assert.equal(r.headers.get("content-type"), "video/mp4");
    assert.equal(r.headers.get("content-range"), `bytes ${start}-${end}/1024`);
    assert.equal(Number(r.headers.get("content-length")), end - start + 1);
    assert.deepEqual(
      Buffer.from(await r.arrayBuffer()),
      bytes.subarray(start, end + 1),
    );
  }
  for (const range of ["bytes=1024-", "bytes=20-19", "bytes=-0"]) {
    const r = await call(path, { headers: { range } });
    assert.equal(r.status, 416);
    assert.equal(r.headers.get("content-range"), "bytes */1024");
  }
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 86400000);
  assert.equal(
    (await call(path, { headers: { range: "bytes=0-1" } })).status,
    404,
  );
});
test("only finite lifetimes; invalid names and sizes are rejected before storage", async () => {
  for (const ttl of ["0", "never", "30d", "__proto__", ""])
    assert.equal((await upload("a", ttl)).status, 400);
  for (const n of ["a\r\nB: bad", "../test", ".", "a\\b", ""])
    assert.equal((await upload(n)).status, 400);
  assert.equal((await upload("a", "1h", 95 * 1024 * 1024 + 1)).status, 413);
});
test("reads stop at the deadline even before the scheduled sweep", async (t) => {
  const files = [];
  for (const [ttl, ms] of Object.entries({
    "1h": 3600000,
    "6h": 21600000,
    "1d": 86400000,
    "3d": 259200000,
    "7d": 604800000,
  })) {
    const r = await upload("photo.png", ttl);
    assert.equal(r.status, 201);
    const { url, expires } = await r.json();
    assert.ok(Math.abs(expires - Date.now() - ms) < 5000);
    files.push({ path: new URL(url).pathname, expires });
  }
  const { path, expires } = files[0];
  t.mock.method(Date, "now", () => expires);
  assert.equal((await call(path)).status, 404);
  assert.equal((await call(path, { method: "HEAD" })).status, 404);
  assert.ok(await env.FILES.head(path.slice(1)));
  await app.scheduled({}, env);
  assert.equal(await env.FILES.head(path.slice(1)), null);
  assert.equal((await call(files[1].path)).status, 200);
});
function call(path, init = {}) {
  assert.ok(app, "Worker must handle the request");
  return app.fetch(new Request(origin + path, init), env);
}
async function session(sub = "test", ttl = 900) {
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("session")
    .setIssuer(origin)
    .setSubject(sub)
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttl)
    .sign(new TextEncoder().encode(SESSION_KEY));
  return "__Host-box=" + jwt;
}
test("upload requires an authentic unexpired session and a same-origin request", async () => {
  for (const cookie of ["", "__Host-box=bad", await session("test", -30)])
    assert.equal(
      (
        await call("/api/upload", {
          method: "POST",
          headers: { cookie, origin },
        })
      ).status,
      401,
    );
  const cookie = await session();
  assert.equal(
    (
      await call("/api/upload", {
        method: "POST",
        headers: { cookie, origin: "https://other.desuwa.moe" },
      })
    ).status,
    403,
  );
  assert.deepEqual(
    await (await call("/api/session", { headers: { cookie } })).json(),
    { signedIn: true },
  );
});
test("authorization starts with PKCE and rejects forged callbacks", async () => {
  const r = await call("/auth/login");
  const u = new URL(r.headers.get("location"));
  assert.equal(u.origin + u.pathname, "https://account.desuwa.moe/oidc/auth");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("redirect_uri"), origin + "/auth/callback");
  assert.ok(u.searchParams.get("nonce"));
  assert.equal(u.searchParams.get("scope"), "openid");
  assert.match(r.headers.get("set-cookie"), /HttpOnly/);
  const forged = await call("/auth/callback?state=wrong&code=bad", {
    headers: { cookie: r.headers.get("set-cookie").split(";")[0] },
  });
  assert.equal(forged.status, 400);
  assert.doesNotMatch(forged.headers.get("set-cookie") || "", /__Host-box=/);
});
const limit = 10 * 1024 ** 3;
async function multipart(action, headers = {}, body, sub = "test") {
  return call("/api/" + action, {
    method: "POST",
    headers: {
      origin,
      cookie: await session(sub),
      ...headers,
      ...(body ? { "Content-Length": String(body.length) } : {}),
    },
    body,
  });
}
function start(size, ttl = "1h") {
  return multipart("start", {
    "X-Size": String(size),
    "X-Filename": "movie.mp4",
    "X-Expiry": ttl,
  });
}
test("multipart accepts 10 GiB exactly and signs only the owner's numbered, sized parts", async () => {
  assert.equal((await start(limit + 1)).status, 413);
  assert.equal((await start(1, "forever")).status, 400);
  const r = await start(limit);
  assert.equal(r.status, 201);
  const { ticket, partSize } = await r.json();
  assert.equal(partSize, 32 * 1024 ** 2);
  const h = { "X-Ticket": ticket, "X-Part": "320" };
  assert.equal((await multipart("part", h, undefined, "other")).status, 403);
  assert.equal(
    (await multipart("part", { ...h, "X-Ticket": ticket + "z" })).status,
    403,
  );
  for (const n of ["321", "0", "1.5"])
    assert.equal((await multipart("part", { ...h, "X-Part": n })).status, 400);
  const u = new URL((await (await multipart("part", h)).json()).url);
  assert.match(u.pathname, /^\/desuwa-box\/[\w-]{22}\.mp4$/);
  assert.equal(u.searchParams.get("partNumber"), "320");
  assert.equal(
    u.searchParams.get("X-Amz-SignedHeaders"),
    "content-length;host",
  );
  assert.equal(u.searchParams.get("X-Amz-Expires"), "900");
  assert.equal((await multipart("complete", h, "[]")).status, 400);
  assert.equal((await multipart("abort", h)).status, 204);
});
test("multipart completion preserves metadata, bytes and expiry on retry", async () => {
  const { ticket } = await (await start(5)).json();
  const h = { "X-Ticket": ticket };
  const u = new URL(
    (await (await multipart("part", { ...h, "X-Part": "1" })).json()).url,
  );
  const key = u.pathname.split("/").pop();
  const m = await bucket.resumeMultipartUpload(
    key,
    u.searchParams.get("uploadId"),
  );
  const { etag } = await m.uploadPart(1, "hello");
  const body = JSON.stringify([etag]);
  assert.equal((await call("/" + key)).status, 404);
  assert.equal((await multipart("complete", h, body, "other")).status, 403);
  const first = await multipart("complete", h, body);
  assert.equal(first.status, 201);
  const share = await first.json();
  assert.equal(share.url, origin + "/" + key);
  assert.ok(Math.abs(share.expires - Date.now() - 3600000) < 5000);
  assert.deepEqual(await (await multipart("complete", h, body)).json(), share);
  const res = await call("/" + key);
  assert.match(res.headers.get("content-disposition"), /movie.mp4/);
  assert.equal(await res.text(), "hello");
});
