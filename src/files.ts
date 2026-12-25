import { base64url } from "jose";
import { origin } from "./auth.ts";
import { preview } from "./preview.ts";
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
  if (o.customMetadata?.bytes && String(o.size) !== o.customMetadata.bytes)
    return 0;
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
function disposition(name: string, inline: boolean) {
  const fallback = name.replace(/[^a-zA-Z0-9 ._+-]/gu, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
export function describe(req: Request, owner: string) {
  const ttl = req.headers.get("X-Expiry") ?? "";
  if (!lifetimes.has(ttl))
    return new Response("Choose an expiry time.", { status: 400 });
  const name = filename(req);
  if (!name)
    return new Response("Rename the file and try again.", { status: 400 });
  const suffix = name.match(/^.+(\.[a-z0-9]{1,12})$/i)?.[1].toLowerCase() ?? "";
  const key =
    base64url.encode(crypto.getRandomValues(new Uint8Array(16))) + suffix;
  return { key, customMetadata: { owner, ttl, name: base64url.encode(name) } };
}
export async function upload(req: Request, bucket: R2Bucket, owner: string) {
  const info = describe(req, owner);
  if (info instanceof Response) return info;
  const header = req.headers.get("Content-Length");
  if (!header || !/^\d+$/.test(header))
    return new Response("Missing file length.", { status: 411 });
  if (Number(header) > maxBytes)
    return new Response("File exceeds 95 MiB.", { status: 413 });
  if (req.headers.has("Content-Encoding"))
    return new Response("Send raw file bytes.", { status: 415 });
  const obj = await bucket.put(info.key, req.body ?? "", {
    onlyIf: { etagDoesNotMatch: "*" },
    customMetadata: info.customMetadata,
  });
  if (!obj) return new Response("Retry upload.", { status: 409 });
  return shared(obj);
}
export function shared(obj: R2Object) {
  return Response.json(
    { url: origin + "/" + obj.key, expires: expiration(obj) },
    { status: 201 },
  );
}
// Ignore unsupported multi-range requests. Invalid bounds on a single range
// are unsatisfiable and must not fall through to a full download.
function byteRange(req: Request, size: number) {
  if (req.method !== "GET" || req.headers.has("If-Range")) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(req.headers.get("Range") ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const offset = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const end =
    match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (offset > end) return "unsatisfiable";
  return { offset, length: end - offset + 1 };
}
export async function download(req: Request, bucket: R2Bucket, key: string) {
  const obj = await bucket.head(key);
  if (!obj || !(expiration(obj) > Date.now()) || !obj.customMetadata?.name)
    return notFound();
  const name = new TextDecoder().decode(
    base64url.decode(obj.customMetadata.name),
  );
  const range = byteRange(req, obj.size);
  if (range === "unsatisfiable")
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${obj.size}`,
        "Accept-Ranges": "bytes",
      },
    });
  const force = new URL(req.url).searchParams.get("download") === "1";
  const media = force ? null : await preview(bucket, obj, name);
  const headers = new Headers({
    "Content-Disposition": disposition(name, !!media),
    "Content-Type": media?.type ?? "application/octet-stream",
    "Content-Length": String(range?.length ?? obj.size),
    "Accept-Ranges": "bytes",
  });
  if (req.method === "HEAD") return new Response(null, { headers });
  if (range)
    headers.set(
      "Content-Range",
      `bytes ${range.offset}-${range.offset + range.length - 1}/${obj.size}`,
    );
  let body;
  if (media?.complete)
    body = range
      ? media.complete.subarray(range.offset, range.offset + range.length)
      : media.complete;
  else {
    const file = await bucket.get(key, range ? { range } : {});
    if (!file) return notFound();
    body = file.body;
  }
  return new Response(body, { status: range ? 206 : 200, headers });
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
          (o.key.startsWith("device/") &&
            Number(o.customMetadata?.deviceUntil) + 600000 <= Date.now()) ||
          (filePath.test("/" + o.key) &&
            expiration(o) > 0 &&
            expiration(o) <= Date.now()),
      )
      .map((o) => o.key);
    if (expired.length) await bucket.delete(expired);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
