import { base64url } from "jose";
import { origin } from "./auth.ts";
const lifetimes = new Map([
  ["1h", 1],
  ["6h", 6],
  ["1d", 24],
  ["3d", 72],
  ["7d", 168],
]);
export const filePath = /^\/[\w-]{22}(?:\.[a-z0-9]{1,12})?$/;
const maxBytes = 95 * 1024 * 1024;
const notFound = () =>
  new Response("File missing or expired.", { status: 404 });
function expiration(o: R2Object) {
  const hours = lifetimes.get(o.customMetadata?.ttl ?? "");
  return hours ? o.uploaded.getTime() + hours * 3600000 : 0;
}
function filename(req: Request) {
  try {
    const name = decodeURIComponent(req.headers.get("X-Filename") ?? "");
    if (
      !name.trim() ||
      /^\.+$/.test(name) ||
      /[\x00-\x1f\x7f-\x9f\\/\u202a-\u202e\u2066-\u2069]/u.test(name) ||
      new TextEncoder().encode(name).length > 768
    )
      return null;
    return name;
  } catch {
    return null;
  }
}
function disposition(name: string) {
  const fallback = name.replace(/[^a-zA-Z0-9 ._+-]/gu, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
export async function upload(req: Request, bucket: R2Bucket, owner: string) {
  const ttl = req.headers.get("X-Expiry") ?? "";
  if (!lifetimes.has(ttl))
    return new Response("Choose an expiry time.", { status: 400 });
  const name = filename(req);
  if (!name)
    return new Response("Rename the file and try again.", { status: 400 });
  const header = req.headers.get("Content-Length");
  if (!header || !/^\d+$/.test(header))
    return new Response("Missing file length.", { status: 411 });
  if (Number(header) > maxBytes)
    return new Response("File exceeds 95 MiB.", { status: 413 });
  if (req.headers.has("Content-Encoding"))
    return new Response("Send raw file bytes.", { status: 415 });
  const suffix = name.match(/^.+(\.[a-z0-9]{1,12})$/i)?.[1].toLowerCase() ?? "";
  const key =
    base64url.encode(crypto.getRandomValues(new Uint8Array(16))) + suffix;
  const obj = await bucket.put(key, req.body ?? "", {
    onlyIf: { etagDoesNotMatch: "*" },
    customMetadata: { owner, ttl, name: base64url.encode(name) },
  });
  if (!obj) return new Response("Retry upload.", { status: 409 });
  return Response.json(
    { url: origin + "/" + key, expires: expiration(obj) },
    { status: 201 },
  );
}
export async function download(req: Request, bucket: R2Bucket, key: string) {
  const obj =
    req.method === "HEAD" ? await bucket.head(key) : await bucket.get(key);
  if (!obj) return notFound();
  const body = obj && "body" in obj ? (obj as R2ObjectBody).body : null;
  if (!(expiration(obj) > Date.now()) || !obj.customMetadata?.name) {
    await body?.cancel();
    return notFound();
  }
  const name = new TextDecoder().decode(
    base64url.decode(obj.customMetadata.name),
  );
  return new Response(body, {
    headers: {
      "Content-Disposition": disposition(name),
      "Content-Type": "application/octet-stream",
      "Content-Length": String(obj.size),
    },
  });
}
export async function remove(bucket: R2Bucket, key: string, owner: string) {
  if ((await bucket.head(key))?.customMetadata?.owner !== owner)
    return notFound();
  await bucket.delete(key);
  return new Response(null, { status: 204 });
}
export async function sweep(bucket: R2Bucket) {
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({
      cursor,
      include: ["customMetadata"],
      limit: 500,
    });
    const expired = page.objects
      .filter(
        (o) =>
          filePath.test("/" + o.key) &&
          expiration(o) > 0 &&
          expiration(o) <= Date.now(),
      )
      .map((o) => o.key);
    if (expired.length) await bucket.delete(expired);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
