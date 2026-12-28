// Safety checks on what the AI wrote, run before anything is committed.
//
// The rule is "nothing new that can run code or load something from outside":
// for each risky pattern, the edited file may not contain more occurrences than
// the original. Existing uses (the site's own scripts, onerror on images) stay
// allowed, so text edits inside the translations script still work.

const RISKY_HTML: Array<[string, RegExp]> = [
  ["<script>-tag", /<script\b/gi],
  ["<iframe>", /<iframe\b/gi],
  ["<object>/<embed>", /<(object|embed|applet)\b/gi],
  ["skjema (<form>/<input>)", /<(form|input|textarea|select)\b/gi],
  ["<meta>", /<meta\b/gi],
  ["<link>", /<link\b/gi],
  ["<base>", /<base\b/gi],
  ["<style>", /<style\b/gi],
  ["hendelsesattributt (on...=)", /\son[a-z]+\s*=/gi],
  ["javascript:-lenke", /javascript\s*:/gi],
  ["data:-adresse", /data\s*:\s*(text|application)\//gi],
  ["srcdoc", /\ssrcdoc\s*=/gi],
  ["eval/Function", /\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(/g],
  ["nettverkskall", /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|\bimport\s*\(/g],
  ["cookies/lagring", /document\.cookie|localStorage|sessionStorage|indexedDB/g],
  ["innerHTML/outerHTML/insertAdjacentHTML", /\.(inner|outer)HTML\b|insertAdjacentHTML|document\.write/g],
  ["setTimeout/setInterval med tekst", /set(Timeout|Interval)\s*\(\s*["'`]/g],
];

const RISKY_CSS: Array<[string, RegExp]> = [
  ["@import", /@import\b/gi],
  ["ekstern url()", /url\(\s*["']?\s*(https?:)?\/\//gi],
  ["javascript:", /javascript\s*:/gi],
  ["expression()", /expression\s*\(/gi],
  ["behavior/-moz-binding", /\bbehavior\s*:|-moz-binding/gi],
  ["</style> eller <script>", /<\/?(style|script)\b/gi],
];

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

function externalHosts(text: string): Set<string> {
  const hosts = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) hosts.add(m[1].toLowerCase());
  return hosts;
}

/** Returns a list of problems (Norwegian, shown to Tone). Empty list = OK. */
export function validateChange(path: string, before: string, after: string): string[] {
  const problems: string[] = [];
  const rules = path.endsWith(".css") ? RISKY_CSS : RISKY_HTML;

  for (const [label, re] of rules) {
    const b = count(before, re);
    const a = count(after, re);
    if (a > b) problems.push(`${path}: ny ${label} er ikke tillatt`);
  }

  // A new outside address is only allowed as a normal link (<a href="https://...">).
  const oldHosts = externalHosts(before);
  for (const m of after.matchAll(/(.{0,12})https?:\/\/([a-z0-9.-]+)/gis)) {
    const host = m[2].toLowerCase();
    if (oldHosts.has(host)) continue;
    const isLink = path.endsWith(".html") && /href\s*=\s*["']$/i.test(m[1]);
    if (!isLink) problems.push(`${path}: ny ekstern adresse (${host}) er bare lov som vanlig lenke`);
  }

  // Basic structure checks, to catch an edit that broke the file.
  if (path.endsWith(".html")) {
    for (const tag of ["<html", "</html>", "<body", "</body>", "</head>"]) {
      if (!after.includes(tag)) problems.push(`${path}: mangler ${tag}, filen ser ødelagt ut`);
    }
    if (count(after, /<script\b/gi) !== count(after, /<\/script>/gi)) {
      problems.push(`${path}: <script>-tagger går ikke opp, filen ser ødelagt ut`);
    }
  } else if (count(after, /\{/g) !== count(after, /\}/g)) {
    problems.push(`${path}: krøllparenteser går ikke opp, CSS-en ser ødelagt ut`);
  }

  return [...new Set(problems)];
}
