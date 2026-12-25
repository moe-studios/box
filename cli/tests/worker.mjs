// Run from cli/. Bridge local HTTP to the actual Worker and ephemeral R2 binding.
import { chromium } from "playwright-core";
import { getPlatformProxy } from "wrangler";
import { SignJWT } from "jose";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import app from "../../src/index.ts";
import { storage } from "../../src/multipart.ts";
const origin = "https://box.desuwa.moe";
const proxy = await getPlatformProxy({
  configPath: "../wrangler.toml",
  persist: false,
});
const env = {
  FILES: proxy.env.FILES,
  DEVICES: { limit: async () => ({ success: true }) },
  SESSION_KEY: randomBytes(48).toString("hex"),
  UPLOADS: { limit: async () => ({ success: true }) },
  R2_SIGNER: JSON.stringify({
    accessKeyId: "test",
    secretAccessKey: randomBytes(32).toString("hex"),
  }),
};
const token = await new SignJWT({})
  .setProtectedHeader({ alg: "HS256" })
  .setAudience("session")
  .setIssuer(origin)
  .setSubject("local-test")
  .setExpirationTime("5m")
  .sign(new TextEncoder().encode(env.SESSION_KEY));
const dir = mkdtempSync(join(tmpdir(), "box-cli-"));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  args: ["--disable-dev-shm-usage"],
});
async function approve(code) {
  const page = await browser.newPage({ viewport: { width: 380, height: 750 } });
  await page
    .context()
    .addCookies([
      {
        name: "__Host-box",
        value: token,
        url: origin,
        secure: true,
        httpOnly: true,
      },
    ]);
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    assert.equal(url.origin, origin);
    if (url.pathname === "/box.css")
      return route.fulfill({
        path: "../public/box.css",
        contentType: "text/css",
      });
    const headers = await req.allHeaders();
    const body = req.postDataBuffer();
    if (body) headers["content-length"] = String(body.length);
    const result = await app.fetch(
      new Request(req.url(), { method: req.method(), headers, body }),
      env,
    );
    await route.fulfill({
      status: result.status,
      headers: Object.fromEntries(result.headers),
      body: await result.text(),
    });
  });
  await page.goto(origin + "/device");
  await page
    .getByLabel("Terminal code")
    .fill(code.match(/.{4}/g).join("-").toLowerCase());
  await page.getByRole("button", { name: "Approve upload access" }).click();
  await page.getByText("Access approved").waitFor({ timeout: 5000 });
  await page.close();
}
let puts = 0;
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    const data = await new Response(req).arrayBuffer();
    if (req.method === "PUT") {
      assert(
        !req.headers.authorization &&
          !req.headers.cookie &&
          !req.headers["x-ticket"],
      );
      assert.equal(Number(req.headers["content-length"]), data.byteLength);
      if (++puts === 1) {
        res.writeHead(503).end();
        return;
      }
      const upload = env.FILES.resumeMultipartUpload(
        url.pathname.split("/").pop(),
        url.searchParams.get("uploadId"),
      );
      const { etag } = await upload.uploadPart(
        Number(url.searchParams.get("partNumber")),
        data,
      );
      res.writeHead(200, { ETag: `"${etag}"` }).end();
      return;
    }
    const reply = await app.fetch(
      new Request(url, {
        method: req.method,
        headers: req.headers,
        body: data.byteLength ? data : undefined,
      }),
      env,
    );
    if (url.pathname === "/api/device/start" && reply.ok) {
      const { code } = await reply.clone().json();
      await approve(code);
    }
    if (url.pathname === "/api/part" && reply.ok) {
      const signed = await reply.json();
      assert(signed.url.startsWith(storage + "/"));
      res.end(JSON.stringify({ url: signed.url.replace(storage, local) }));
      return;
    }
    if (req.method === "GET")
      assert.equal(
        decodeURIComponent(
          reply.headers.get("content-disposition").split("''")[1],
        ),
        url.pathname.endsWith(".bin") ? "猫 %.bin" : "empty.txt",
      );
    res.writeHead(reply.status).end(Buffer.from(await reply.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(400).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const local = `http://127.0.0.1:${server.address().port}`;
try {
  const files = ["猫 %.bin", "empty.txt"].map((n) => join(dir, n));
  writeFileSync(files[0], randomBytes(32 * 1024 * 1024 + 123));
  writeFileSync(files[1], "");
  const child = spawn(
    "cargo",
    ["test", "--locked", "worker_roundtrip", "--", "--ignored"],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        TEST_SESSION: join(dir, "session"),
        TEST_ORIGIN: local,
        TEST_FILES: files.join(delimiter),
      },
    },
  );
  assert.equal((await once(child, "exit"))[0], 0);
  assert.equal(puts, 3);
} finally {
  await browser.close();
  server.close();
  await proxy.dispose();
  rmSync(dir, { recursive: true });
}
