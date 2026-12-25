import {
  base64url,
  createRemoteJWKSet,
  jwtVerify,
  SignJWT,
  type JWTPayload,
} from "jose";

export const origin = "https://box.desuwa.moe";
const issuer = "https://account.desuwa.moe";
const client_id = "desuwa-box";
const redirect_uri = origin + "/auth/callback";
const jwks = createRemoteJWKSet(new URL(issuer + "/oidc/jwks"));
const utf = new TextEncoder();
const random = () =>
  base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const cookieName = (kind: string) =>
  kind === "session" ? "__Host-box" : "__Host-flow";
function cookie(kind: string, value = "", seconds = 0) {
  return `${cookieName(kind)}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
}
async function sign(
  secret: string,
  kind: string,
  claims: JWTPayload,
  seconds: number,
) {
  if (!secret || secret.length < 32) throw new Error("Session key missing");
  const value = await new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origin)
    .setAudience(kind)
    .setIssuedAt()
    .setExpirationTime(`${seconds}s`)
    .sign(utf.encode(secret));
  return cookie(kind, value, seconds);
}
export async function read(req: Request, secret: string, kind = "session") {
  const prefix = cookieName(kind) + "=";
  const value = req.headers
    .get("Cookie")
    ?.split(/;\s*/)
    .find((v) => v.startsWith(prefix))
    ?.slice(prefix.length);
  if (!value || !secret || secret.length < 32) return null;
  try {
    return (
      await jwtVerify(value, utf.encode(secret), {
        issuer: origin,
        audience: kind,
        algorithms: ["HS256"],
        requiredClaims: ["exp"],
      })
    ).payload;
  } catch {
    return null;
  }
}
export function logout() {
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": cookie("session") },
  });
}
export async function login(secret: string, device = false) {
  const verifier = random(),
    nonce = random(),
    state = random();
  const challenge = base64url.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", utf.encode(verifier))),
  );
  const params = new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: "code",
    scope: "openid",
    nonce,
    state,
    code_challenge_method: "S256",
    code_challenge: challenge,
  });
  return new Response(null, {
    status: 303,
    headers: {
      Location: issuer + "/oidc/auth?" + params,
      "Set-Cookie": await sign(
        secret,
        "flow",
        { verifier, nonce, state, device },
        600,
      ),
    },
  });
}
export async function callback(req: Request, secret: string) {
  const flow = await read(req, secret, "flow");
  const p = new URL(req.url).searchParams,
    code = p.get("code");
  const fail = () =>
    new Response(
      "Sign-in failed or expired. Return to box.desuwa.moe and try again.",
      { status: 400, headers: { "Set-Cookie": cookie("flow") } },
    );
  if (
    !code ||
    !flow ||
    typeof flow.verifier !== "string" ||
    flow.state !== p.get("state") ||
    p.get("iss") !== issuer
  )
    return fail();
  try {
    const r = await fetch(issuer + "/oidc/token", {
      method: "POST",
      // workerd accepts manual; the !r.ok guard rejects every redirect.
      redirect: "manual",
      body: new URLSearchParams({
        client_id,
        redirect_uri,
        code,
        code_verifier: flow.verifier,
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return fail();
    const { id_token } = (await r.json()) as { id_token: string };
    const { payload } = await jwtVerify(id_token, jwks, {
      issuer,
      audience: client_id,
      algorithms: ["RS256", "ES256"],
      requiredClaims: ["exp", "sub", "iat", "nonce"],
      maxTokenAge: "5m",
      clockTolerance: 10,
    });
    if (
      !payload.sub ||
      payload.nonce !== flow.nonce ||
      (payload.azp !== undefined && payload.azp !== client_id) ||
      payload.aud !== client_id
    )
      return fail();
    const headers = new Headers({
      Location: flow.device === true ? "/device" : "/",
      "Set-Cookie": cookie("flow"),
    });
    headers.append(
      "Set-Cookie",
      await sign(secret, "session", { sub: payload.sub }, 43200),
    );
    return new Response(null, { status: 303, headers });
  } catch {
    return fail();
  }
}
