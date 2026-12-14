import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../src/index.ts";
test("page is served with external scripts and only supported expiries", async () => {
  const res = await worker.fetch(new Request("https://box.desuwa.moe/"), {
    ASSETS: {
      fetch: async () => new Response(await readFile("public/index.html")),
    },
  });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /href="\/auth\/login"/);
  assert.match(html, /type="file"/);
  assert.match(html, /src="\/box.js"/);
  assert.deepEqual(
    [...html.matchAll(/name="ttl"\s+value="([^"]+)"/g)].map((m) => m[1]),
    ["1h", "6h", "1d", "3d", "7d"],
  );
  assert.match(html, /value="1d"\s+checked/);
  assert.match(html, /original\s+filename/i);
});
