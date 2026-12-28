// Sevencs editor: a chat page where Tone asks for changes to the website.
// Every request is checked for a valid Cloudflare Access login first.
// Changes are committed to the "dev" branch only; main (sevencs.ch) is never touched.

import Anthropic from "@anthropic-ai/sdk";
import { verifyAccess, type AccessEnv } from "./access";
import { runTurn, type ChatTurn } from "./claude";
import {
  COMMIT_PREFIX,
  ConflictError,
  EDITABLE_FILES,
  commitFiles,
  commitUrl,
  getFile,
  getHead,
  listAssets,
  undoLast,
  type EditableFile,
  type GitHubEnv,
} from "./github";
import { validateChange } from "./validate";

interface Env extends AccessEnv, GitHubEnv {
  ASSETS: Fetcher;
  ANTHROPIC_API_KEY: string;
  PREVIEW_URL: string;
}

const MAX_MESSAGE_CHARS = 4000;
const MAX_HISTORY = 20;

function securityHeaders(env: Env): Record<string, string> {
  let preview = "'none'";
  try {
    preview = new URL(env.PREVIEW_URL).origin;
  } catch {}
  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "connect-src 'self'",
      `frame-src ${preview}`,
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "object-src 'none'",
    ].join("; "),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
  };
}

function withHeaders(res: Response, env: Env): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(securityHeaders(env))) out.headers.set(k, v);
  return out;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

function parseHistory(body: unknown): ChatTurn[] | null {
  const msgs = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(msgs) || msgs.length === 0) return null;
  const turns = msgs.slice(-MAX_HISTORY);
  // History must start with the user and alternate user/assistant, ending with the user.
  while (turns.length && (turns[0] as ChatTurn).role !== "user") turns.shift();
  const out: ChatTurn[] = [];
  for (const [i, m] of turns.entries()) {
    const t = m as ChatTurn;
    const role = i % 2 === 0 ? "user" : "assistant";
    if (t?.role !== role || typeof t.content !== "string" || !t.content.trim()) return null;
    if (t.content.length > MAX_MESSAGE_CHARS) return null;
    out.push({ role, content: t.content });
  }
  return out.length && out[out.length - 1].role === "user" ? out : null;
}

async function handleChat(request: Request, env: Env): Promise<Response> {
  const history = parseHistory(await request.json().catch(() => null));
  if (!history) return json({ error: "Ugyldig melding (tom eller for lang)." }, 400);
  if (!env.ANTHROPIC_API_KEY) return json({ error: "Editoren er ikke ferdig satt opp (mangler API-nøkkel)." }, 500);

  const head = await getHead(env);
  const original = Object.fromEntries(
    await Promise.all(EDITABLE_FILES.map(async (p) => [p, await getFile(env, p, head.sha)] as const)),
  ) as Record<EditableFile, string>;
  const assets = await listAssets(env, head.sha);

  let result;
  try {
    result = await runTurn(env.ANTHROPIC_API_KEY, history, original, assets);
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return json({ error: "For mange forespørsler akkurat nå. Prøv igjen om litt." }, 429);
    if (err instanceof Anthropic.AuthenticationError) return json({ error: "API-nøkkelen virker ikke. Kontakt administrator." }, 500);
    if (err instanceof Anthropic.APIError) {
      console.error("Claude API error", err.status, err.message);
      return json({ error: "Claude svarte ikke som forventet. Prøv igjen." }, 502);
    }
    console.error("turn failed", err);
    return json({ error: "Noe gikk galt. Prøv igjen, eller formuler deg litt annerledes." }, 500);
  }

  const changed = result.changed.filter((p) => result.files[p] !== original[p]);
  if (changed.length === 0) return json({ reply: result.reply, changed: false });

  const problems = changed.flatMap((p) => validateChange(p, original[p], result.files[p]));
  if (problems.length) {
    console.warn("change rejected", problems);
    return json({
      reply: result.reply,
      changed: false,
      rejected:
        "Endringen ble stoppet av sikkerhetskontrollen og er ikke lagret. Administrator må gjøre denne endringen. Detaljer: " +
        problems.join("; "),
    });
  }

  const summary = history[history.length - 1].content.replace(/\s+/g, " ").trim();
  const title = `${COMMIT_PREFIX} ${summary.length > 70 ? summary.slice(0, 67) + "..." : summary}`;
  const message = `${title}\n\nForespørsel:\n${summary}\n\nSvar:\n${result.reply}\n\nLaget via editoren.`;
  try {
    const sha = await commitFiles(
      env,
      head,
      Object.fromEntries(changed.map((p) => [p, result.files[p]])),
      message,
    );
    return json({ reply: result.reply, changed: true, commit: { sha, url: commitUrl(env, sha) } });
  } catch (err) {
    if (err instanceof ConflictError) {
      return json({ error: "Nettsiden ble endret samtidig av noen andre. Send meldingen på nytt." }, 409);
    }
    throw err;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const email = await verifyAccess(request, env);
    if (!email) return withHeaders(new Response("Ingen tilgang.", { status: 403 }), env);

    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return withHeaders(await env.ASSETS.fetch(request), env);

    // Only same-origin JavaScript may call the API (blocks cross-site requests).
    if (request.method !== "GET") {
      if (request.headers.get("Origin") !== url.origin) return withHeaders(json({ error: "Ugyldig opprinnelse." }, 403), env);
      if (!(request.headers.get("Content-Type") ?? "").startsWith("application/json")) {
        return withHeaders(json({ error: "Ugyldig forespørsel." }, 415), env);
      }
    }

    try {
      let res: Response;
      if (url.pathname === "/api/status" && request.method === "GET") {
        const head = await getHead(env);
        res = json({
          email,
          previewUrl: env.PREVIEW_URL,
          head: { sha: head.sha, message: head.message.split("\n")[0], date: head.date },
          canUndo: head.message.startsWith(COMMIT_PREFIX),
        });
      } else if (url.pathname === "/api/chat" && request.method === "POST") {
        res = await handleChat(request, env);
      } else if (url.pathname === "/api/undo" && request.method === "POST") {
        const r = await undoLast(env);
        res = r
          ? json({ ok: true, undone: r.undone, commit: { sha: r.sha, url: commitUrl(env, r.sha) } })
          : json({ error: "Det er ingen endring fra editoren å angre." }, 409);
      } else {
        res = json({ error: "Ikke funnet." }, 404);
      }
      return withHeaders(res, env);
    } catch (err) {
      console.error("request failed", err);
      const status = err instanceof ConflictError ? 409 : 500;
      return withHeaders(json({ error: "Noe gikk galt på serveren. Prøv igjen." }, status), env);
    }
  },
} satisfies ExportedHandler<Env>;
