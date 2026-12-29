import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import { createStationPull, type Pull, repository } from "./github.ts";
import { stationEdit, suggest, validatedSchema } from "./suggestion.ts";

const eventSchema = z.object({
  action: z.literal("labeled"),
  label: z.object({ name: z.literal("check-stream") }),
  issue: z.object({ number: z.int().positive(), body: z.string(), state: z.literal("open") }),
});
// Only GitHub's issue author can supply attribution, never form text or the labeler.
const contributorSchema = z.object({
  type: z.literal("User"),
  id: z.int().positive(),
  login: z
    .string()
    .max(39)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/i)
    .refine((login) => login.toLowerCase() !== "ghost"),
});
type Issue = { user: unknown; state: string; body: string | null; labels: { name: string }[] };

export async function publishSuggestion(options: {
  repo: string;
  base: string;
  run: string;
  attempt: string;
  token: string;
  app: string;
  event: unknown;
  validated: unknown;
}) {
  const { repo, base, run, attempt, token, app } = options;
  const { issue } = eventSchema.parse(options.event);
  const { observation, digest } = validatedSchema.parse(options.validated);

  // Rebuild from the event and a clean checkout. Only a typed observation
  // crosses jobs. Never apply a patch or probe the URL with write access.
  const proposal = await suggest(issue.body, undefined, async () => ({ outcome: "ok", ...observation }));
  if (!proposal.path) throw new Error("Cannot reconstruct the checked suggestion");
  const { path, station, message } = proposal;
  const edit = stationEdit(path, station);
  if (edit.digest !== digest) throw new Error("The proposed file differs from the validated edit");

  const api = repository(repo, token);
  const prefix = `bitdial-suggestion/${issue.number}/`;
  // Preserve any reviewer edits on an existing branch, even on a rerun.
  for (let page = 1; ; page++) {
    const pulls = await api<Pull[]>(
      `pulls?state=open&base=main&per_page=100&page=${page}`,
      "GET",
      undefined,
      app,
    );
    const open = pulls.find((pr) => pr.head.repo?.full_name === repo && pr.head.ref.startsWith(prefix));
    if (open)
      return `PR #${open.number} is already open for this issue. Its contents were left unchanged. To propose the version checked here, close that PR, then remove and reapply the check-stream label.`;
    if (pulls.length < 100) break;
  }
  const latest = await api<{ sha: string }>("commits/main");
  if (latest.sha !== base)
    return "The catalog branch changed during validation. Remove and reapply the check-stream label to validate against the latest version.";
  const current = await api<Issue>(`issues/${issue.number}`);
  if (
    current.state !== "open" ||
    current.body !== issue.body ||
    !current.labels.some((l) => l.name === "check-stream")
  )
    return;

  // The PR never quotes free text. Only tell the reviewer that there is some.
  const details = issue.body.split(/^### Additional details[ \t]*$/m)[1]?.trim();
  const author = contributorSchema.safeParse(current.user).data;
  const action = existsSync(path) ? "Replace stream URL for" : "Add station";
  const pr = await createStationPull(api, app, {
    base,
    branch: `${prefix}${run}-${attempt}`,
    path,
    json: edit.json,
    title: `${action} ${basename(path, ".json")} (issue #${issue.number})`,
    coAuthor: author ? `${author.login} <${author.id}+${author.login}@users.noreply.github.com>` : undefined,
    body: [
      `Closes #${issue.number}`,
      ...(author ? [`Suggested by @${author.login}`] : []),
      message,
      ...(details && details !== "_No response_"
        ? [
            `**The suggestion has additional details.** Read them in #${issue.number} and add what listeners need to know as a \`note\`.`,
          ]
        : []),
      `[Validated edit and checks](https://github.com/${repo}/actions/runs/${run}) for \`${path}\`.`,
    ].join("\n\n"),
  });
  const thanks = author ? `Thanks for the suggestion, @${author.login}! ` : "";
  return `${thanks}Opened PR #${pr.number} for review.`;
}

if (import.meta.main) {
  const {
    GITHUB_REPOSITORY: repo,
    GITHUB_SHA: base,
    GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_EVENT_PATH: event,
    GITHUB_OUTPUT: output,
    GH_TOKEN: token,
    APP_TOKEN: app,
    VALIDATED: validated,
  } = process.env;
  if (
    process.env.GITHUB_REF !== "refs/heads/main" ||
    process.env.GITHUB_EVENT_NAME !== "issues" ||
    !repo ||
    !base ||
    !run ||
    !attempt ||
    !event ||
    !output ||
    !token ||
    !app ||
    !validated
  )
    throw new Error("Requires a validated issue event on main and GitHub App credentials");
  const reply = await publishSuggestion({
    repo,
    base,
    run,
    attempt,
    token,
    app,
    event: JSON.parse(readFileSync(event, "utf8")),
    validated: JSON.parse(validated),
  });
  if (reply) appendFileSync(output, `reply=${reply}\n`);
}
