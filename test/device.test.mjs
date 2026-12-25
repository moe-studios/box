import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { SignJWT } from "jose";
import { getPlatformProxy } from "wrangler";
import app from "../src/index.ts";
const proxy = await getPlatformProxy({ persist: false });
test.after(() => proxy.dispose());
const origin = "https://box.desuwa.moe",
  SESSION_KEY = randomBytes(40).toString("hex");
const limit = { limit: async () => ({ success: true }) };
const env = {
  SESSION_KEY,
  FILES: proxy.env.FILES,
  DEVICES: limit,
  UPLOADS: limit,
};
const cookie =
  "__Host-box=" +
  (await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origin)
    .setSubject("test")
    .setAudience("session")
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(SESSION_KEY)));
const call = (path, headers = {}, body, method = "POST") =>
  app.fetch(
    new Request(origin + path, {
      method,
      headers: { origin, ...headers },
      body,
    }),
    env,
  );
const start = () => call("/api/device/start");
test("pairing requires browser consent, separate proof, one exchange and revocable upload-only access", async () => {
  const r = await start();
  assert.equal(r.status, 200);
  const { code, secret } = await r.json();
  assert.match(code, /^[A-Z2-9]{12}$/);
  const poll = (proof = secret) =>
    call("/api/device/poll", { "X-Device": code, "X-Proof": proof });
  const approve = (headers) =>
    call(
      "/device",
      { "Content-Length": String(code.length + 5), ...headers },
      new URLSearchParams({ code }),
    );
  assert.equal((await poll()).status, 202);
  assert.equal((await approve({})).status, 401);
  assert.equal(
    (await approve({ cookie, origin: "https://example.org" })).status,
    403,
  );
  assert.equal((await approve({ cookie })).status, 200);
  assert.equal((await approve({ cookie })).status, 409);
  assert.equal((await poll("x".repeat(43))).status, 410);
  const pair = await Promise.all([poll(), poll()]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 410]);
  const { token } = await pair.find((r) => r.ok).json();
  const auth = { authorization: "Bearer " + token };
  assert.equal(
    (
      await call("/api/upload", {
        ...auth,
        "X-Filename": "a",
        "X-Expiry": "1h",
        "Content-Length": "0",
      })
    ).status,
    201,
  );
  assert.equal(
    (await call("/api/" + "a".repeat(22), auth, undefined, "DELETE")).status,
    401,
  );
  assert.equal((await call("/api/device/logout", auth)).status, 204);
  assert.equal((await call("/api/upload", auth)).status, 401);
});
test("device page uses fixed login return and explicit consent", async () => {
  const page = await call("/device", { cookie }, undefined, "GET");
  assert.match(await page.text(), /Approve upload access/);
  assert.equal(page.headers.get("referrer-policy"), "same-origin");
  assert.equal((await call("/device", {}, undefined, "GET")).status, 303);
});
test("pending codes and active sessions have separate hard deadlines", async () => {
  const pending = await (await start()).json();
  const name = "device/" + pending.code;
  const state = await (await env.FILES.get(name)).json();
  assert(
    state.until > Date.now() + 590000 && state.until <= Date.now() + 600000,
  );
  await env.FILES.put(
    name,
    JSON.stringify({ ...state, until: Date.now() - 1 }),
  );
  assert.equal(
    (
      await call("/api/device/poll", {
        "X-Device": pending.code,
        "X-Proof": pending.secret,
      })
    ).status,
    410,
  );
  const { code, secret } = await (await start()).json();
  assert.equal(
    (
      await call(
        "/device",
        { cookie, "Content-Length": "17" },
        new URLSearchParams({ code }),
      )
    ).status,
    200,
  );
  const { token } = await (
    await call("/api/device/poll", { "X-Device": code, "X-Proof": secret })
  ).json();
  const data = await (await env.FILES.get("device/" + code)).json();
  assert(
    data.until > Date.now() + 604790000 && data.until <= Date.now() + 604800000,
  );
  await env.FILES.put(
    "device/" + code,
    JSON.stringify({ ...data, until: Date.now() - 1 }),
  );
  assert.equal(
    (await call("/api/upload", { authorization: "Bearer " + token })).status,
    401,
  );
});
