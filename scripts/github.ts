import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

// Repeat a failed read once. Repeating a write could open a second branch or PR.
async function read(send: () => Promise<Response>, pause: number) {
  const response = await send().catch(() => null);
  if (response && response.status < 500) return response;
  await setTimeout(pause);
  return send();
}

export function repository(repo: string, token: string, pause = 2000) {
  return async function api<T>(path: string, method = "GET", body?: unknown, auth = token): Promise<T> {
    const send = () =>
      fetch(`https://api.github.com/repos/${repo}/${path}`, {
        method,
        headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    const response = method === "GET" ? await read(send, pause) : await send();
    if (!response.ok) {
      const reason = (await response.text()).replace(/\s+/g, " ").slice(0, 300);
      throw new Error(`GitHub ${method} ${path}: ${response.status} ${reason}`);
    }
    return response.json() as Promise<T>;
  };
}

export type Pull = {
  user: { type: string } | null;
  number: number;
  head: { ref: string; repo: { full_name: string } | null };
  body: string | null;
  html_url: string;
};

// Call from a clean checkout of the validated base. GitHub requires the old
// blob ID for a replacement and no blob ID for a new file.
export async function createStationPull(
  api: ReturnType<typeof repository>,
  app: string,
  change: {
    base: string;
    branch: string;
    path: string;
    json: Buffer;
    title: string;
    body: string;
    coAuthor?: string;
  },
) {
  const { base, branch, path, json, title, body, coAuthor } = change;
  if (
    !/^bitdial-(archive|format|suggestion)\/[a-z0-9/-]+$/.test(branch) ||
    !/^src\/data\/stations\/[a-z0-9]+(-[a-z0-9]+)*\.json$/.test(path)
  )
    throw new Error("Expected a proposal branch and a single station file");
  const sha = existsSync(path)
    ? execFileSync("git", ["hash-object", "--", path], { encoding: "utf8" }).trim()
    : undefined;
  const message = coAuthor ? `${title}\n\nCo-authored-by: ${coAuthor}` : title;
  await api("git/refs", "POST", { ref: `refs/heads/${branch}`, sha: base }, app);
  await api(`contents/${path}`, "PUT", { branch, message, sha, content: json.toString("base64") }, app);
  return api<Pull>("pulls", "POST", { head: branch, base: "main", title, body }, app);
}
