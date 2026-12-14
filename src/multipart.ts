import { AwsV4Signer } from "aws4fetch";
import { SignJWT, jwtVerify } from "jose";
import { origin } from "./auth.ts";
import { describe, shared } from "./files.ts";

export const storage =
  "https://f97093bac8d84a0eb995c9c7f40bf984.r2.cloudflarestorage.com";
const limit = 10 * 1024 ** 3;
const partSize = 32 * 1024 ** 2;
const audience = "box-multipart";
const utf = new TextEncoder();
interface Env {
  FILES: R2Bucket;
  SESSION_KEY: string;
  R2_SIGNER: string;
}
interface Upload {
  key: string;
  uploadId: string;
  size: number;
}
const invalid = () => new Response("Invalid upload details.", { status: 400 });

export async function start(req: Request, env: Env, owner: string) {
  const info = describe(req, owner);
  if (info instanceof Response) return info;
  const size = Number(req.headers.get("X-Size"));
  if (size > limit)
    return new Response("File exceeds 10 GiB.", { status: 413 });
  if (!Number.isSafeInteger(size) || size < 1) return invalid();
  if (!env.R2_SIGNER) throw Error("Missing R2 credentials");
  const { key, uploadId } = await env.FILES.createMultipartUpload(info.key, {
    customMetadata: { ...info.customMetadata, bytes: String(size) },
  });
  // The client cannot substitute another key, upload ID or size. This ticket
  // is not a session: each operation also requires the matching login.
  const ticket = await new SignJWT({ key, uploadId, size })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(audience)
    .setSubject(owner)
    .setIssuer(origin)
    .setExpirationTime("12h")
    .sign(utf.encode(env.SESSION_KEY));
  return Response.json({ ticket, partSize }, { status: 201 });
}

export async function manage(
  req: Request,
  env: Env,
  owner: string,
  path: string,
) {
  const verified = await jwtVerify<Upload>(
    req.headers.get("X-Ticket") ?? "",
    utf.encode(env.SESSION_KEY),
    {
      issuer: origin,
      subject: owner,
      audience,
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    },
  ).catch(() => null);
  if (!verified)
    return new Response("Invalid or expired upload.", { status: 403 });
  const { key, uploadId, size } = verified.payload;
  const count = Math.ceil(size / partSize);
  if (path === "/api/part") {
    const n = Number(req.headers.get("X-Part"));
    if (!Number.isInteger(n) || n < 1 || n > count) return invalid();
    const length = Math.min(partSize, size - (n - 1) * partSize);
    const url = new URL(`${storage}/desuwa-box/${key}`);
    url.searchParams.set("uploadId", uploadId);
    url.searchParams.set("partNumber", String(n));
    url.searchParams.set("X-Amz-Expires", "900");
    // XHR sets Content-Length from the Blob. Do not omit it from SigV4:
    // a valid part URL must not authorize an arbitrarily large PUT.
    const { accessKeyId, secretAccessKey } = JSON.parse(env.R2_SIGNER);
    const signer = new AwsV4Signer({
      accessKeyId,
      secretAccessKey,
      url: url.href,
      service: "s3",
      region: "auto",
      method: "PUT",
      headers: { "content-length": String(length) },
      allHeaders: true,
      signQuery: true,
    });
    return Response.json({ url: (await signer.sign()).url.href });
  }
  const upload = env.FILES.resumeMultipartUpload(key, uploadId);
  if (path === "/api/abort") {
    await upload.abort();
    return new Response(null, { status: 204 });
  }
  const length = Number(req.headers.get("Content-Length"));
  if (!length || length > 98304 || req.headers.has("Content-Encoding"))
    return invalid();
  const tags = await req.json().catch(() => null);
  if (
    !Array.isArray(tags) ||
    tags.length !== count ||
    !tags.every(
      (t) => typeof t === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(t),
    )
  )
    return invalid();
  // Retrying a lost completion response must return the original link.
  let obj = await env.FILES.head(key);
  if (!obj) {
    await upload.complete(
      tags.map((etag, i) => ({ partNumber: i + 1, etag })),
    );
    // The live completion response can omit metadata. Read the stored object
    // before returning a link, just as the download handler will.
    obj = await env.FILES.head(key);
    if (!obj) throw Error("Multipart object unavailable");
  }
  if (obj.customMetadata?.owner !== owner || obj.size !== size)
    return invalid();
  return shared(obj);
}
