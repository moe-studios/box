import { login, logout, read, callback, origin } from "./auth.ts";
import { upload, download, remove, sweep, filePath } from "./files.ts";
import { start, manage, storage } from "./multipart.ts";
import { device, deviceUser } from "./device.ts";
interface Env {
  DEVICES: RateLimit;
  R2_SIGNER: string;
  SESSION_KEY: string;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  UPLOADS: RateLimit;
}
async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url),
    path = url.pathname,
    method = req.method;
  if (url.protocol !== "https:")
    return new Response(null, {
      status: 308,
      headers: { location: origin + path + url.search },
    });
  if (method === "GET" && path === "/auth/login") return login(env.SESSION_KEY);
  if (method === "GET" && path === "/auth/callback")
    return callback(req, env.SESSION_KEY);
  if (path === "/device" || path.startsWith("/api/device/"))
    return device(req, env, path);
  if (path.startsWith("/api/")) {
    const cli =
      method === "POST" &&
      [
        "/api/upload",
        "/api/start",
        "/api/part",
        "/api/complete",
        "/api/abort",
      ].includes(path);
    const sub = req.headers.has("authorization")
      ? cli
        ? (await deviceUser(req, env))?.sub
        : undefined
      : (await read(req, env.SESSION_KEY))?.sub;
    if (path === "/api/session" && method === "GET")
      return Response.json({ signedIn: !!sub });
    if (!sub) return new Response("Please sign in again.", { status: 401 });
    if (req.headers.get("Origin") !== origin)
      return new Response("Wrong origin.", { status: 403 });
    if (path === "/api/logout" && method === "POST") return logout();
    if (
      method === "POST" &&
      (path === "/api/upload" || path === "/api/start")
    ) {
      if (!(await env.UPLOADS.limit({ key: sub })).success)
        return new Response("Too many uploads. Wait one minute and retry.", {
          status: 429,
        });
      if (path === "/api/start") return start(req, env, sub);
      return upload(req, env.FILES, sub);
    }
    if (
      method === "POST" &&
      ["/api/part", "/api/complete", "/api/abort"].includes(path)
    )
      return manage(req, env, sub, path);
    if (method === "DELETE" && filePath.test(path.slice(4)))
      return remove(env.FILES, path.slice(5), sub);
  }
  if ((method === "GET" || method === "HEAD") && filePath.test(path))
    return download(req, env.FILES, path.slice(1));
  if (
    (method === "GET" || method === "HEAD") &&
    ["/", "/box.js", "/box.css"].includes(path)
  )
    return env.ASSETS.fetch(req);
  return new Response("Not found.", { status: 404 });
}
export default {
  async scheduled(_event: ScheduledController, env: Env) {
    await sweep(env.FILES);
  },
  async fetch(req: Request, env: Env) {
    let res: Response;
    try {
      res = await route(req, env);
    } catch {
      res = new Response("Service unavailable. Please retry.", { status: 503 });
    }
    const out = new Response(res.body, res);
    out.headers.set("Cache-Control", "private, no-store, no-transform");
    out.headers.set(
      "Referrer-Policy",
      new URL(req.url).pathname === "/device" ? "same-origin" : "no-referrer",
    );
    out.headers.set("X-Content-Type-Options", "nosniff");
    out.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    const base = "default-src 'none'; frame-ancestors 'none'; base-uri 'none';";
    let policy = `${base} form-action 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' ${storage}/desuwa-box/`;
    if (out.headers.has("Content-Disposition")) {
      policy = `${base} form-action 'none'; sandbox`;
      const type = out.headers.get("Content-Type") ?? "";
      const resource = origin + new URL(req.url).pathname;
      // Native media documents re-fetch their own URL for seeking. An opaque
      // origin breaks playback. Do not permit scripts or cross-origin reads.
      if (/^(audio|video)\//.test(type))
        policy += ` allow-same-origin; media-src ${resource}`;
      if (type.startsWith("image/"))
        policy += `; img-src ${resource}; style-src-attr 'unsafe-inline'`;
    }
    out.headers.set("Content-Security-Policy", policy);
    return out;
  },
} satisfies ExportedHandler<Env>;
