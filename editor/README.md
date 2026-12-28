# Sevencs editor

A chat page where Tone asks for changes to the website in plain language. Claude (Opus 5.5 through the Claude API) edits `index.html` / `styles.css`, the editor checks the change and saves it as a commit on the `dev` branch. The dev preview updates about a minute later. Nothing reaches `main` (sevencs.ch) without a pull request that the owner merges.

## How it is secured

| Layer | What it does |
|---|---|
| Cloudflare Access | Only the listed email addresses can open the editor (one-time code by email). |
| Login check in the Worker | Every request, including the page itself, verifies the signed Access token (signature, audience, issuer, expiry, email allow-list). If Access is misconfigured or not set up, everyone is refused. |
| Secrets | The Claude API key and GitHub token live only in Cloudflare's encrypted secrets. They are never sent to the browser or stored in this public repo. |
| Branch limit | The editor only writes to `dev` (hard-coded refusal of `main`/`test`), and `main` is protected on GitHub. |
| Edit limit | Claude has one tool: replace exact text in `index.html` or `styles.css`. No other files, no shell, no internet access. |
| Safety check | Before saving, the change is rejected if it adds scripts, event handlers, iframes, forms, network calls, cookies, outside images/fonts/styles, or breaks the file (`src/validate.ts`). New outside links (`<a href>`) are allowed. |
| Browser | Strict Content-Security-Policy, no framing, server text is shown as plain text (never as HTML), same-origin check on all writes. |
| Undo | "Angre siste endring" adds a new commit that restores the previous version. History is kept. |

## One-time setup

### 1. GitHub token (only for this repo)
github.com → Settings → Developer settings → Fine-grained tokens → Generate new token
- Name: `sevencs-editor`, expiration: 1 year (set a reminder to renew it)
- Repository access: **Only select repositories** → `sevencs_dev`
- Permissions → Repository → **Contents: Read and write** (nothing else)

### 2. Claude API key
console.anthropic.com
- Settings → Limits: set a **monthly spend limit** first (for example $20)
- API keys → Create key, name `sevencs-editor`

### 3. Cloudflare Worker
Workers & Pages → Create → Import a repository → `sevencs_dev`
- Project name: `sevencs-editor` (must match `wrangler.jsonc`)
- **Root directory: `editor`**
- Build command: empty. Deploy command: `npx wrangler deploy`
- After it is created, in Settings → Build: production branch `main`, **turn off builds for non-production branches**, build watch paths: include `editor/*`

Until steps 4 and 5 are done, the editor refuses everyone. That is expected.

### 4. Login (Cloudflare Access)
In the `sevencs-editor` Worker → Settings → Domains & Routes → `workers.dev` → **enable Cloudflare Access**.
Open "Manage Cloudflare Access" and set the policy to allow only Tone's and your email addresses.
Note two values:
- the application's **Application Audience (AUD) Tag**
- your **team domain**, like `yourteam.cloudflareaccess.com` (Zero Trust → Settings)

### 5. Variables and secrets
In the Worker → Settings → Variables and Secrets:

| Name | Type | Value |
|---|---|---|
| `ANTHROPIC_API_KEY` | Secret | the key from step 2 |
| `GITHUB_TOKEN` | Secret | the token from step 1 |
| `ALLOWED_EMAILS` | Secret | Tone's and your email, comma-separated |
| `ACCESS_TEAM_DOMAIN` | Text | from step 4 |
| `ACCESS_AUD` | Text | from step 4 |

`GITHUB_REPO`, `EDIT_BRANCH` and `PREVIEW_URL` come from `wrangler.jsonc`.

## Development

Requires Node 22.19 or newer.

```bash
npm install
npm test          # safety-check and login tests
npm run check     # TypeScript
```

The Worker cannot be used locally without a real Cloudflare Access login, by design.

## Costs

- Claude API: each message sends the whole website (roughly 20,000–25,000 tokens) plus the answer. An estimate is about 10–20 US cents per change (repeat steps within one change are cached and much cheaper). Check the real cost in the Console after the first few changes. The spend limit from step 2 is the hard ceiling.
- Cloudflare Workers free plan: if the editor fails with "exceeded CPU" errors in the Worker logs, it needs Workers Paid ($5/month).
