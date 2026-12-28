// Run: npm test. Signs test tokens with a throwaway key and serves it as fake Access certs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyAccess } from "../src/access.ts";

const TEAM = "example.cloudflareaccess.com";
const AUD = "test-aud";
const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ALLOWED_EMAILS: "tone@example.com, Owner@Example.com" };

const pair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const other = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };

globalThis.fetch = (async (url: string) => {
  assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
  return new Response(JSON.stringify({ keys: [jwk] }));
}) as typeof fetch;

const b64url = (data: Uint8Array | string) =>
  Buffer.from(typeof data === "string" ? new TextEncoder().encode(data) : data)
    .toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function token(payload: Record<string, unknown>, key = pair.privateKey, kid = "k1") {
  const head = b64url(JSON.stringify({ alg: "RS256", kid }));
  const body = b64url(JSON.stringify(payload));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}
const now = () => Math.floor(Date.now() / 1000);
const good = () => ({ aud: [AUD], iss: `https://${TEAM}`, exp: now() + 600, email: "tone@example.com" });
const req = (t?: string) => new Request("https://editor.test/", t ? { headers: { "Cf-Access-Jwt-Assertion": t } } : {});

test("valid token for an allowed email is accepted", async () => {
  assert.equal(await verifyAccess(req(await token(good())), env), "tone@example.com");
  assert.equal(await verifyAccess(req(await token({ ...good(), email: "OWNER@example.com" })), env), "owner@example.com");
});

test("missing, forged or wrong tokens are refused", async () => {
  assert.equal(await verifyAccess(req(), env), null);
  assert.equal(await verifyAccess(req("not.a.token"), env), null);
  assert.equal(await verifyAccess(req(await token(good(), other.privateKey)), env), null, "signed by another key");
  assert.equal(await verifyAccess(req(await token({ ...good(), email: "stranger@example.com" })), env), null, "email not allowed");
  assert.equal(await verifyAccess(req(await token({ ...good(), aud: ["other-app"] })), env), null, "wrong audience");
  assert.equal(await verifyAccess(req(await token({ ...good(), iss: "https://evil.cloudflareaccess.com" })), env), null, "wrong issuer");
  assert.equal(await verifyAccess(req(await token({ ...good(), exp: now() - 10 })), env), null, "expired");
  const t = await token(good());
  const [h, , s] = t.split(".");
  const tampered = `${h}.${b64url(JSON.stringify({ ...good(), email: "owner@example.com" }))}.${s}`;
  assert.equal(await verifyAccess(req(tampered), env), null, "payload changed after signing");
});

test("refuses everyone when not configured", async () => {
  const t = await token(good());
  assert.equal(await verifyAccess(req(t), { ...env, ACCESS_AUD: "" }), null);
  assert.equal(await verifyAccess(req(t), { ...env, ALLOWED_EMAILS: "" }), null);
  assert.equal(await verifyAccess(req(t), { ...env, ACCESS_TEAM_DOMAIN: "" }), null);
});
