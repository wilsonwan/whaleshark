import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { codexAdapter, installedCodex } from "../apps/server/src/codex.ts";
import { codexCounts } from "../apps/server/src/codex-usage.ts";
import { nextLimitObservation } from "../apps/server/src/usage/limits.ts";
import type { ClientConnection, Result } from "../packages/protocol/src/index.ts";
import {
  defaultTiming,
  isFields,
  openSession,
  turnTools,
  type CheckView,
  type Timing,
} from "./claude-code-check.ts";
import type { CodexLogEntry } from "./codex-check.ts";

type Report = Result<"usage.report">;

export function judgeUsage(
  entries: CodexLogEntry[],
  session: string,
  sessions: Report,
  models: Report,
) {
  const log = entries.filter((entry) => entry.session === session);
  const requests = log.filter(
    (entry) => entry.fromAdapter && entry.message.method === "turn/start",
  );
  const request = requests[0]?.message;
  if (requests.length !== 1 || !request || !isFields(request.params)) return false;
  const { threadId, model } = request.params;
  if (typeof threadId !== "string" || typeof model !== "string") return false;
  const answer = log.find((entry) => !entry.fromAdapter && entry.message.id === request.id)?.message
    .result;
  if (!isFields(answer) || !isFields(answer.turn) || typeof answer.turn.id !== "string")
    return false;
  const turn = answer.turn.id;
  let selected = model;
  let total: ReturnType<typeof codexCounts>;
  let completed = false;
  for (const { fromAdapter, message } of log.slice(log.indexOf(requests[0]!) + 1)) {
    const p = message.params;
    if (fromAdapter || !isFields(p) || p.threadId !== threadId) continue;
    if (message.method === "turn/completed" && isFields(p.turn) && p.turn.id === turn) {
      completed = p.turn.status === "completed";
      break;
    }
    if (p.turnId !== turn) continue;
    if (message.method === "model/rerouted" && typeof p.toModel === "string") selected = p.toModel;
    if (message.method === "thread/tokenUsage/updated" && isFields(p.tokenUsage))
      total = codexCounts(p.tokenUsage.total);
  }
  if (!completed || !total || !(total.input + total.cacheRead + total.cacheWrite + total.output))
    return false;
  const row = sessions.rows[0];
  const group = models.rows[0];
  if (
    sessions.rows.length !== 1 ||
    !row ||
    !("session" in row) ||
    row.session !== session ||
    models.rows.length !== 1 ||
    !group ||
    !("model" in group) ||
    group.model !== selected ||
    row.agent !== "codex" ||
    group.agent !== "codex"
  )
    return false;
  return [row, group, models.totals, sessions.totals].every(
    (figures) =>
      figures.turns === 1 &&
      figures.input === total.input &&
      figures.output === total.output &&
      figures.cacheRead === total.cacheRead &&
      figures.cacheWrite === total.cacheWrite &&
      figures.reportedCostMicros === 0 &&
      (figures.priced === "estimated" || figures.priced === "unpriced"),
  );
}

export async function codexProcesses(proc: string) {
  const ids = new Set<string>();
  for (const id of await readdir(proc)) {
    if (!/^\d+$/u.test(id)) continue;
    try {
      if ((await readFile(join(proc, id, "comm"), "utf8")).startsWith("codex")) ids.add(id);
    } catch (error) {
      if (!isFields(error) || (error.code !== "ENOENT" && error.code !== "ESRCH")) throw error;
    }
  }
  return ids;
}

interface Run {
  proc?: string;
  project: string;
  client: ClientConnection;
  view: CheckView;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  read: () => Promise<CodexLogEntry[]>;
  out: (line: string) => void;
  timing?: Timing;
}

export async function checkUsage({
  proc = "/proc",
  client,
  view,
  env,
  signal,
  project,
  read,
  out,
  timing = defaultTiming,
}: Run) {
  const adapter = codexAdapter({ locate: installedCodex });
  const options = {
    env: env as Record<string, string>,
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  };
  const status = await adapter.check(options);
  if (status.state !== "ready") {
    out("Skipped limits and the usage turn. Codex is not ready and signed in.");
    throw new Error();
  }
  const before = await codexProcesses(proc);
  const start = nextLimitObservation();
  const limits = await adapter.readLimits!(options);
  const after = await codexProcesses(proc);
  if (
    !limits.observed ||
    limits.observed <= start ||
    !limits.windows.length ||
    [...after].some((id) => !before.has(id))
  )
    throw new Error();
  out(
    "Pass fresh plan window. No thread, turn or MCP startup reported and no new Codex process left running.",
  );
  out("Skipped spending a reset. Unverified live limit stops and per-turn dollar cost.");
  const directory = await client.call("directory.subscribe", {});
  view.applyEntities(directory.entities);
  const { project: added } = await client.call("projects.add", { path: project });
  await client.call("projects.setTrust", { project: added.id, trust: "trusted" });
  const session = await openSession(client, view, added.id, "ask", timing, "codex");
  await client.call("sessions.rename", { session, title: "Codex usage check" });
  out("One short turn will spend usage and may remain in Codex history.");
  const since = Date.now();
  const turn = await turnTools(client, view, session, timing, undefined).observed(
    "usage",
    "Reply with just OK. Do not use tools.",
  );
  if ("failure" in turn || turn.state !== "done") throw new Error();
  const range = { since, until: Date.now() + 1, agent: "codex", project: added.id };
  const sessions = await client.call("usage.report", { ...range, by: "session" });
  const models = await client.call("usage.report", { ...range, by: "model" });
  if (!judgeUsage(await read(), session, sessions, models)) throw new Error();
  out("Pass session and model reports match the whole turn.");
}
