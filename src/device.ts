import { base64url } from "jose";
import { login, origin, read } from "./auth.ts";
interface Env {
  FILES: R2Bucket;
  SESSION_KEY: string;
  DEVICES: RateLimit;
}
type RecordData = {
  proof: string;
  until: number;
  sub?: string;
  active?: boolean;
};
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const generate = () =>
  base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const digest = async (value: string) =>
  base64url.encode(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  );
const gone = () => new Response(null, { status: 410 });
const unauthorized = () => new Response(null, { status: 401 });
const key = (code: string) => "device/" + code;
function page(content: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect a terminal · Desuwa Box</title><link rel="stylesheet" href="/box.css"><header><h1><a href="/">Desuwa Box</a></h1></header><main class="device">${content}</main></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}
const form = `<h2>Connect a terminal</h2><p>Enter the code shown by <strong>desuwa-box login</strong> on your own machine. This lets that terminal upload files and create public links for 7 days.</p><p><strong>Never enter a code someone sent you.</strong> If you didn’t start this login, close this page.</p><form method="post" action="/device"><label for="code">Terminal code</label><input id="code" name="code" required autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="20" placeholder="XXXX-XXXX-XXXX"><button type="submit">Approve upload access</button> <a href="/">Cancel</a></form>`;
async function store(
  bucket: R2Bucket,
  code: string,
  data: RecordData,
  onlyIf: R2Conditional,
) {
  return bucket.put(key(code), JSON.stringify(data), {
    onlyIf,
    customMetadata: { deviceUntil: String(data.until) },
  });
}
export async function device(req: Request, env: Env, path: string) {
  const browser = path === "/device";
  if (browser && req.method === "GET")
    return (await read(req, env.SESSION_KEY))?.sub
      ? page(form)
      : login(env.SESSION_KEY, true);
  if (req.method !== "POST") return new Response(null, { status: 405 });
  if (req.headers.get("Origin") !== origin)
    return new Response(null, { status: 403 });
  const ip = req.headers.get("CF-Connecting-IP") ?? "local";
  const limited = async (action: string) =>
    !(await env.DEVICES.limit({ key: action + ":" + ip })).success;
  if (path === "/api/device/start") {
    if (await limited("start")) return new Response(null, { status: 429 });
    const code = Array.from(
      crypto.getRandomValues(new Uint8Array(12)),
      (n) => alphabet[n % 32],
    ).join("");
    const secret = generate();
    if (
      !(await store(
        env.FILES,
        code,
        { until: Date.now() + 600000, proof: await digest(secret) },
        { etagDoesNotMatch: "*" },
      ))
    )
      return new Response(null, { status: 409 });
    return Response.json({ code, secret });
  }
  if (browser) {
    const sub = (await read(req, env.SESSION_KEY))?.sub;
    if (!sub) return unauthorized();
    if (await limited("approve"))
      return page("Too many attempts. Wait a minute.", 429);
    if (
      !req.headers
        .get("content-type")
        ?.startsWith("application/x-www-form-urlencoded") ||
      Number(req.headers.get("content-length") ?? 513) > 512
    )
      return page("Invalid form.", 400);
    const code = (new URLSearchParams(await req.text()).get("code") ?? "")
      .toUpperCase()
      .replace(/[ -]/g, "");
    const invalid = () =>
      page(
        '<h2>Code unavailable</h2><p>Check the code or start a new login.</p><a href="/device">Try again</a>',
        409,
      );
    if (!/^[A-Z2-9]{12}$/.test(code)) return invalid();
    const obj = await env.FILES.get(key(code));
    if (!obj) return invalid();
    const data = await obj.json<RecordData>();
    if (
      data.sub ||
      data.until <= Date.now() ||
      !(await store(
        env.FILES,
        code,
        { ...data, sub },
        { etagMatches: obj.etag },
      ))
    )
      return invalid();
    return page(
      "<h2>Access approved</h2><p>Return to your terminal. You can close this tab.</p><p>Run <code>desuwa-box logout</code> to revoke access early.</p>",
    );
  }
  if (path === "/api/device/poll") {
    const code = req.headers.get("X-Device") ?? "",
      secret = req.headers.get("X-Proof") ?? "";
    if (!/^[A-Z2-9]{12}$/.test(code) || !/^[-_a-zA-Z0-9]{43}$/.test(secret))
      return gone();
    if (await limited("poll:" + code))
      return new Response(null, { status: 429 });
    const obj = await env.FILES.get(key(code));
    if (!obj) return gone();
    const data = await obj.json<RecordData>();
    if (
      data.active ||
      data.until <= Date.now() ||
      data.proof !== (await digest(secret))
    )
      return gone();
    if (!data.sub) return new Response(null, { status: 202 });
    const token = generate();
    if (
      !(await store(
        env.FILES,
        code,
        {
          active: true,
          sub: data.sub,
          proof: await digest(token),
          until: Date.now() + 604800000,
        },
        { etagMatches: obj.etag },
      ))
    )
      return gone();
    return Response.json({ token: code + "." + token });
  }
  if (path === "/api/device/logout") {
    const identity = await deviceUser(req, env);
    if (!identity) return unauthorized();
    await env.FILES.delete(key(identity.code));
    return new Response(null, { status: 204 });
  }
  return new Response(null, { status: 404 });
}
export async function deviceUser(req: Request, env: Env) {
  const match = /^Bearer ([A-Z2-9]{12})\.([-_a-zA-Z0-9]{43})$/.exec(
    req.headers.get("authorization") ?? "",
  );
  if (!match) return;
  const obj = await env.FILES.get(key(match[1]));
  if (!obj) return;
  const data = await obj.json<RecordData>();
  if (
    data.active &&
    data.until > Date.now() &&
    data.proof === (await digest(match[2]))
  )
    return { sub: data.sub, code: match[1] };
}
