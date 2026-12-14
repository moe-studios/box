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
test("browser advertises the direct 10 GiB limit", async () => {
  for (const file of ["index.html", "box.js"]) {
    const text = await readFile("public/" + file, "utf8");
    assert.ok(text.includes("10 GiB"));
    assert.ok(!text.includes("95 MiB"));
  }
});
