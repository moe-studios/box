import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import app from "../src/index.ts";

test("code exchange binds the verifier, audience, signature and nonce before issuing a session", async (t) => {
  const issuer = "https://account.desuwa.moe",
    origin = "https://box.desuwa.moe";
  const env = { SESSION_KEY: randomBytes(48).toString("hex") };
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const start = await app.fetch(new Request(origin + "/auth/login"), env);
  const params = new URL(start.headers.get("location")).searchParams;
  const cookie = start.headers.get("set-cookie").split(";")[0];
  const callback = new URL(origin + "/auth/callback");
  callback.search = new URLSearchParams({
    code: "fixture",
    iss: issuer,
    state: params.get("state"),
  });
  let nonce = "wrong";
  let form;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (String(url) === issuer + "/oidc/jwks")
      return Response.json({
        keys: [{ ...jwk, kid: "fixture", alg: "RS256" }],
      });
    assert.equal(String(url), issuer + "/oidc/token");
    assert.equal(opts.method, "POST");
    form = opts.body;
    const id_token = await new SignJWT({ nonce })
      .setProtectedHeader({ alg: "RS256", kid: "fixture" })
      .setAudience("desuwa-box")
      .setIssuer(issuer)
      .setIssuedAt()
      .setSubject("test")
      .setExpirationTime("5m")
      .sign(privateKey);
    return Response.json({ id_token });
  });
  const go = () =>
    app.fetch(new Request(callback, { headers: { cookie } }), env);
  assert.equal((await go()).status, 400);
  nonce = params.get("nonce");
  const r = await go();
  assert.equal(r.status, 303);
  assert.equal(form.get("client_id"), "desuwa-box");
  assert.equal(form.get("redirect_uri"), origin + "/auth/callback");
  assert.equal(
    createHash("sha256").update(form.get("code_verifier")).digest("base64url"),
    params.get("code_challenge"),
  );
  const session = r.headers
    .getSetCookie()
    .find((s) => s.startsWith("__Host-box="));
  assert.match(session, /HttpOnly; Secure; SameSite=Lax/);
  const state = await app.fetch(
    new Request(origin + "/api/session", {
      headers: { cookie: session.split(";")[0] },
    }),
    env,
  );
  assert.deepEqual(await state.json(), { signedIn: true });
  assert.equal(r.headers.get("location"), "/");
  const device = await app.fetch(new Request(origin + "/device"), env);
  const next = new URL(device.headers.get("location")).searchParams;
  nonce = next.get("nonce");
  callback.searchParams.set("state", next.get("state"));
  const returned = await app.fetch(
    new Request(callback, {
      headers: { cookie: device.headers.get("set-cookie").split(";")[0] },
    }),
    env,
  );
  assert.equal(returned.headers.get("location"), "/device");
});
