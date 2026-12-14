import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { Miniflare, Response } from "miniflare";
import { generateKeyPair, exportJWK, SignJWT } from "jose";

// Node's fetch permits redirect modes that workerd may reject before any I/O.
test("workerd exchanges a code, refuses redirects and establishes the signed session", async (t) => {
  const origin = "https://box.desuwa.moe",
    issuer = "https://account.desuwa.moe";
  const date = readFileSync("wrangler.toml", "utf8").match(
    /compatibility_date\s*=\s*"([^"]+)"/,
  )[1];
  const { outputFiles } = await build({
    stdin: {
      contents: `import app from './src/index.ts';export default {fetch(req){return app.fetch(req,{SESSION_KEY:${JSON.stringify(randomBytes(48).toString("hex"))}})}}`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
  });
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = {
    ...(await exportJWK(publicKey)),
    kid: "test-key",
    alg: "RS256",
    use: "sig",
  };
  const calls = [];
  let nonce, exchange;
  const mf = new Miniflare({
    workers: [
      {
        config: {
          name: "box-test",
          compatibilityDate: date,
          manifest: {
            mainModule: "index.js",
            modules: {
              "index.js": { type: "esm", contents: outputFiles[0].text },
            },
          },
        },
        dev: {
          outboundService: {
            type: "fetcher",
            handler: async (req) => {
              calls.push([req.method, req.url]);
              if (req.url === issuer + "/oidc/jwks")
                return Response.json({ keys: [jwk] });
              if (req.url !== issuer + "/oidc/token")
                return new Response(null, { status: 400 });
              exchange = new URLSearchParams(await req.text());
              if (exchange.get("code") === "redirect")
                return new Response(null, {
                  status: 307,
                  headers: { Location: issuer + "/must-not-follow" },
                });
              const id_token = await new SignJWT({ nonce })
                .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
                .setIssuer(issuer)
                .setAudience("desuwa-box")
                .setSubject("test")
                .setIssuedAt()
                .setExpirationTime("1m")
                .sign(privateKey);
              return Response.json({ id_token });
            },
          },
        },
      },
    ],
  });
  t.after(() => mf.dispose());
  async function attempt(code) {
    const login = await mf.dispatchFetch(origin + "/auth/login", {
      redirect: "manual",
    });
    assert.equal(login.status, 303);
    const params = new URL(login.headers.get("location")).searchParams;
    nonce = params.get("nonce");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const callback = new URL(origin + "/auth/callback");
    callback.search = new URLSearchParams({
      code,
      state: params.get("state"),
      iss: issuer,
    });
    const r = await mf.dispatchFetch(callback.href, {
      headers: { cookie },
      redirect: "manual",
    });
    assert.deepEqual(
      calls[0],
      ["POST", issuer + "/oidc/token"],
      "code exchange must reach the token endpoint",
    );
    assert.equal(
      createHash("sha256")
        .update(exchange.get("code_verifier"))
        .digest("base64url"),
      params.get("code_challenge"),
    );
    return r;
  }
  const refused = await attempt("redirect");
  assert.equal(refused.status, 400);
  assert.equal(calls.length, 1);
  await refused.text();
  calls.length = 0;
  const done = await attempt("valid");
  assert.equal(done.status, 303);
  assert.deepEqual(calls[1], ["GET", issuer + "/oidc/jwks"]);
  const cookie = done.headers
    .getSetCookie()
    .find((s) => s.startsWith("__Host-box="))
    .split(";")[0];
  const state = await mf.dispatchFetch(origin + "/api/session", {
    headers: { cookie },
  });
  assert.deepEqual(await state.json(), { signedIn: true });
});
