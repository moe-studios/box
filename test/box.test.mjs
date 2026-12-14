import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { SignJWT } from "jose";
const origin = "https://box.desuwa.moe";
const SESSION_KEY = randomBytes(48).toString("hex");
const env = {
  SESSION_KEY,
  UPLOADS: { limit: async () => ({ success: true }) },
};
import app from "../src/index.ts";
import { getPlatformProxy } from "wrangler";
const proxy = await getPlatformProxy({ persist: false });
// The Node → workerd proxy loses the stream length. Materialize tiny test fixtures only.
const bucket = proxy.env.FILES;
env.FILES = {
  put: async (k, body, opts) =>
    bucket.put(k, await new Response(body).arrayBuffer(), opts),
  get: (k) => bucket.get(k),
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
  const file = await call(path);
  assert.equal(await file.text(), "hello");
  assert.match(file.headers.get("cache-control"), /no-store/);
  const cd = file.headers.get("content-disposition");
  assert.match(cd, /^attachment; filename="[ -~]+"; filename\*=UTF-8''/);
  assert.equal(decodeURIComponent(cd.split("''")[1]), name);
  assert.equal(
    (await call(path, { method: "HEAD" })).headers.get("content-disposition"),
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
