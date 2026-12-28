// Verifies the Cloudflare Access login token on every request.
//
// Cloudflare Access already blocks anyone who is not logged in before the
// request reaches this Worker. This is a second lock: the Worker checks the
// signed token itself, so a mistake in the Access setup (or a request that
// bypasses it) still cannot use the editor. It fails closed: if anything is
// missing or misconfigured, the request is refused.

export interface AccessEnv {
  ACCESS_TEAM_DOMAIN: string; // e.g. "sevencs.cloudflareaccess.com"
  ACCESS_AUD: string; // the Access application's "Application Audience (AUD) Tag"
  ALLOWED_EMAILS: string; // comma-separated
}

type Jwk = JsonWebKey & { kid: string };
let certCache: { url: string; keys: Jwk[]; fetchedAt: number } | null = null;

async function getKeys(team: string, forceRefresh = false): Promise<Jwk[]> {
  const url = `https://${team}/cdn-cgi/access/certs`;
  if (!forceRefresh && certCache && certCache.url === url && Date.now() - certCache.fetchedAt < 3600_000) {
    return certCache.keys;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not fetch Access certs (${res.status})`);
  const body = (await res.json()) as { keys: Jwk[] };
  certCache = { url, keys: body.keys, fetchedAt: Date.now() };
  return body.keys;
}

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Returns the logged-in email, or null if the request is not allowed. */
export async function verifyAccess(request: Request, env: AccessEnv): Promise<string | null> {
  const team = (env.ACCESS_TEAM_DOMAIN ?? "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const aud = (env.ACCESS_AUD ?? "").trim();
  const allowed = (env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (!team || !aud || allowed.length === 0) return null; // not configured: refuse everyone

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0]))) as { alg: string; kid: string };
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1]))) as {
      aud: string | string[];
      exp: number;
      nbf?: number;
      iss: string;
      email?: string;
    };
    if (header.alg !== "RS256") return null;

    let jwk = (await getKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk) jwk = (await getKeys(team, true)).find((k) => k.kid === header.kid); // keys rotated
    if (!jwk) return null;

    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64urlToBytes(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!ok) return null;

    const now = Math.floor(Date.now() / 1000);
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud)) return null;
    if (payload.iss !== `https://${team}`) return null;
    if (typeof payload.exp !== "number" || payload.exp < now) return null;
    if (payload.nbf && payload.nbf > now + 60) return null;

    const email = (payload.email ?? "").toLowerCase();
    return allowed.includes(email) ? email : null;
  } catch {
    return null;
  }
}
