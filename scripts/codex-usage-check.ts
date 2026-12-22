import { plainText } from "../apps/server/src/clean-text.ts";
import { checkModels, CheckFailure, Steps } from "./codex-conversation-check.ts";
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

const empty = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
type Tokens = typeof empty;

function matches(row: Report["totals"], expected: Tokens) {
  const requests = expected.input + expected.cacheRead;
  return (
    row.turns === 1 &&
    row.reportedCostMicros === 0 &&
    row.input === expected.input &&
    row.output === expected.output &&
    row.cacheRead === expected.cacheRead &&
    row.cacheWrite === expected.cacheWrite &&
    row.cacheHitRate === (requests ? expected.cacheRead / requests : null)
  );
}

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
  let total = { ...empty, reasoning: 0 };
  const expected = new Map<string, Tokens>();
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
    if (message.method !== "thread/tokenUsage/updated") continue;
    const next = isFields(p.tokenUsage) && codexCounts(p.tokenUsage.total);
    if (!next) return false;
    const input = next.input - total.input;
    const output = next.output - total.output;
    const cacheRead = next.cacheRead - total.cacheRead;
    const cacheWrite = next.cacheWrite - total.cacheWrite;
    const reasoning = next.reasoning - total.reasoning;
    if (Math.min(input, output, cacheRead, cacheWrite, reasoning) < 0 || reasoning > output)
      return false;
    if (input + output + cacheRead + cacheWrite === 0) continue;
    const group = expected.get(selected) ?? { ...empty };
    group.input += input;
    group.output += output;
    group.cacheRead += cacheRead;
    group.cacheWrite += cacheWrite;
    expected.set(selected, group);
    total = next;
  }
  const row = sessions.rows[0];
  if (
    !completed ||
    !expected.size ||
    sessions.next ||
    models.next ||
    sessions.rows.length !== 1 ||
    !row ||
    !("session" in row) ||
    row.session !== session ||
    row.agent !== "codex" ||
    models.rows.length !== expected.size
  )
    return false;
  let estimated = 0n;
  let unpriced = 0;
  const prices = new Set<Report["totals"]["priced"]>();
  for (const group of models.rows) {
    if (!("model" in group) || !group.model || group.agent !== "codex") return false;
    const tokens = expected.get(group.model);
    if (!tokens || !matches(group, tokens)) return false;
    expected.delete(group.model);
    prices.add(group.priced);
    if (group.priced === "estimated") {
      if (group.unpricedTokens !== 0) return false;
      estimated += BigInt(group.estimatedCostMicros);
    } else if (group.priced === "unpriced") {
      const size = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
      if (group.estimatedCostMicros !== 0 || group.unpricedTokens !== size) return false;
      unpriced += size;
    } else return false;
  }
  const priced = prices.size > 1 ? "mixed" : prices.has("estimated") ? "estimated" : "unpriced";
  return [row, models.totals, sessions.totals].every(
    (figures) =>
      matches(figures, total) &&
      figures.priced === priced &&
      BigInt(figures.estimatedCostMicros) === estimated &&
      figures.unpricedTokens === unpriced,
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
    clean: plainText,
    env: env as Record<string, string>,
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  };
  const status = await adapter.check(options);
  if (status.state !== "ready") {
    out("Skipped limits and the usage turn. Codex is not ready and signed in.");
    throw new Error();
  }
  const [choice] = await checkModels(client, env.CHECK_MODEL, out);
  const steps = new Steps(out);
  await steps.run("plan limits", async () => {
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
      throw new CheckFailure("expected a fresh plan window and no new Codex process");
    out(
      "Pass fresh plan window. No thread, turn or MCP startup reported and no new Codex process left running.",
    );
  });
  out("Skipped spending a reset. Unverified live limit stops and per-turn dollar cost.");
  const directory = await client.call("directory.subscribe", {});
  view.applyEntities(directory.entities);
  const { project: added } = await client.call("projects.add", { path: project });
  await client.call("projects.setTrust", { project: added.id, trust: "trusted" });
  const session = await openSession(client, view, added.id, "ask", timing, "codex", choice);
  await client.call("sessions.rename", { session, title: "Codex usage check" });
  out("One short turn will spend usage and may remain in Codex history.");
  const since = Date.now();
  const turn = await turnTools(client, view, session, timing, undefined).observed(
    "usage",
    "Reply with just OK. Do not use tools.",
  );
  if ("failure" in turn || turn.state !== "done") {
    out("Usage reports unverified: the usage turn did not finish");
    throw new CheckFailure("expected the usage turn to finish done");
  }
  const range = { since, until: Date.now() + 1, agent: "codex", project: added.id };
  const sessions = await client.call("usage.report", { ...range, by: "session" });
  const models = await client.call("usage.report", { ...range, by: "model" });
  if (!judgeUsage(await read(), session, sessions, models))
    throw new CheckFailure("expected both reports to match the turn token counts and costs");
  out("Pass session and model reports match the whole turn.");
  steps.finish();
}
