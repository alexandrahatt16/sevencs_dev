// Reads and writes the website files on GitHub.
//
// The editor only ever touches one branch (EDIT_BRANCH, "dev"). The branch name
// is checked here so a configuration mistake can never point it at "main"
// (which is also protected on GitHub).

export interface GitHubEnv {
  GITHUB_TOKEN: string;
  GITHUB_REPO: string; // "owner/repo"
  EDIT_BRANCH: string; // "dev"
}

export const EDITABLE_FILES = ["index.html", "styles.css"] as const;
export type EditableFile = (typeof EDITABLE_FILES)[number];

export const COMMIT_PREFIX = "Editor:";

export class ConflictError extends Error {}

function branchOf(env: GitHubEnv): string {
  const b = (env.EDIT_BRANCH ?? "").trim();
  if (!b || b === "main" || b === "master" || b === "test") {
    throw new Error(`EDIT_BRANCH must be the working branch, not "${b}"`);
  }
  return b;
}

async function gh(env: GitHubEnv, path: string, init: RequestInit = {}, accept = "application/vnd.github+json") {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) throw new Error("GitHub is not configured");
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: accept,
      "User-Agent": "sevencs-editor",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  return res;
}

async function ghJson<T>(env: GitHubEnv, path: string, init: RequestInit = {}): Promise<T> {
  const res = await gh(env, path, init);
  if (!res.ok) {
    if (res.status === 422 && path.startsWith("/git/refs/")) throw new ConflictError("branch moved");
    throw new Error(`GitHub ${init.method ?? "GET"} ${path} failed: ${res.status}`);
  }
  return (await res.json()) as T;
}

export interface Head {
  sha: string;
  treeSha: string;
  parentSha: string | null;
  message: string;
  date: string;
}

export async function getHead(env: GitHubEnv): Promise<Head> {
  const ref = await ghJson<{ object: { sha: string } }>(env, `/git/ref/heads/${branchOf(env)}`);
  const c = await ghJson<{
    sha: string;
    tree: { sha: string };
    parents: { sha: string }[];
    message: string;
    committer: { date: string };
  }>(env, `/git/commits/${ref.object.sha}`);
  return {
    sha: c.sha,
    treeSha: c.tree.sha,
    parentSha: c.parents[0]?.sha ?? null,
    message: c.message,
    date: c.committer.date,
  };
}

export async function getFile(env: GitHubEnv, path: EditableFile, sha: string): Promise<string> {
  const res = await gh(env, `/contents/${path}?ref=${sha}`, {}, "application/vnd.github.raw");
  if (!res.ok) throw new Error(`could not read ${path}: ${res.status}`);
  return await res.text();
}

export async function listAssets(env: GitHubEnv, sha: string): Promise<string[]> {
  const items = await ghJson<{ name: string; type: string; path: string }[]>(env, `/contents/assets?ref=${sha}`);
  return items.filter((i) => i.type === "file").map((i) => i.path);
}

async function createCommit(env: GitHubEnv, message: string, tree: string, parent: string): Promise<string> {
  const commit = await ghJson<{ sha: string }>(env, `/git/commits`, {
    method: "POST",
    body: JSON.stringify({ message, tree, parents: [parent] }),
  });
  // force: false — if the branch moved since we read it, GitHub refuses (ConflictError).
  await ghJson(env, `/git/refs/heads/${branchOf(env)}`, {
    method: "PATCH",
    body: JSON.stringify({ sha: commit.sha, force: false }),
  });
  return commit.sha;
}

/** Commits the changed files as one commit on top of `head`. */
export async function commitFiles(
  env: GitHubEnv,
  head: Head,
  files: Partial<Record<EditableFile, string>>,
  message: string,
): Promise<string> {
  const entries = Object.entries(files).map(([path, content]) => {
    if (!(EDITABLE_FILES as readonly string[]).includes(path)) throw new Error(`not editable: ${path}`);
    return { path, mode: "100644", type: "blob", content };
  });
  const tree = await ghJson<{ sha: string }>(env, `/git/trees`, {
    method: "POST",
    body: JSON.stringify({ base_tree: head.treeSha, tree: entries }),
  });
  return createCommit(env, message, tree.sha, head.sha);
}

/** Undoes the latest editor commit with a new commit (history is kept). */
export async function undoLast(env: GitHubEnv): Promise<{ sha: string; undone: string } | null> {
  const head = await getHead(env);
  if (!head.message.startsWith(COMMIT_PREFIX) || !head.parentSha) return null;
  const parent = await ghJson<{ tree: { sha: string } }>(env, `/git/commits/${head.parentSha}`);
  const undone = head.message.split("\n")[0].slice(COMMIT_PREFIX.length).trim();
  const sha = await createCommit(env, `${COMMIT_PREFIX} angret «${undone}»`, parent.tree.sha, head.sha);
  return { sha, undone };
}

export function commitUrl(env: GitHubEnv, sha: string): string {
  return `https://github.com/${env.GITHUB_REPO}/commit/${sha}`;
}
