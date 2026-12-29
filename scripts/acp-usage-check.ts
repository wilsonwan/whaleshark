import { plainText } from "../apps/server/src/clean-text.ts";
import { createInterface } from "node:readline/promises";
import { copilot } from "../apps/server/src/copilot.ts";
import { acpAdapter } from "../apps/server/src/acp.ts";
import type { AcpHooks } from "../apps/server/src/acp-hooks.ts";
import { modelOptions } from "../apps/server/src/acp-models.ts";
import {
  loginShellReader,
  readLoginShellEnvironment,
} from "../apps/server/src/agent-environment.ts";
import { dollarMicros } from "../apps/server/src/claude-code-usage.ts";
import { systemSessionClock } from "../apps/server/src/timeline.ts";
import { PlanLimits } from "../apps/server/src/usage/limits.ts";
import type { AgentLimits, ClientConnection, Result } from "../packages/protocol/src/index.ts";
import { checkedTurns, prompts, type AcpLogged } from "./acp-check.ts";
import { answerUsageTrust } from "./acp-approvals-check.ts";
import { conversationEvidence } from "./acp-conversation-check.ts";
import {
  checkReply,
  isFields,
  openSession,
  type CheckView,
  type Timing,
} from "./claude-code-check.ts";

type Report = Result<"usage.report">;
export function judgeAcpUsage(
  entries: readonly AcpLogged[],
  hooks: AcpHooks,
  session: string,
  sessions: Report,
  models: Report,
) {
  const log = entries.filter((entry) => entry.session === session);
  const promptsSent = log.filter(
    (entry) => entry.direction === "to" && entry.message.method === "session/prompt",
  );
  const { updates, completed, promptText, promptModel } = conversationEvidence(log, session);
  if (
    promptsSent.length !== 1 ||
    !completed ||
    promptText !== prompts.reply ||
    sessions.next !== null ||
    models.next !== null
  )
    return false;
  let model = promptModel ?? null;
  if (hooks.promptUsage || hooks.promptTokens) {
    const sent = promptsSent[0]!;
    const params = sent.message.params;
    if (!isFields(params) || typeof params.sessionId !== "string") return false;
    const replies = log
      .slice(log.indexOf(sent) + 1)
      .filter(
        (entry) =>
          entry.direction === "from" &&
          entry.message.method === undefined &&
          entry.message.id === sent.message.id,
      );
    if (hooks.promptUsage && replies.length !== 1) return false;
    for (const update of updates) {
      if (
        update.sessionUpdate === "config_option_update" &&
        (modelOptions(update, plainText)?.current?.id ?? null) !== model
      )
        model = null;
    }
    const result = replies[0]?.message.result;
    const tokens = hooks.promptUsage
      ? hooks.promptUsage(result, model)
      : hooks.promptTokens?.(result, params.sessionId);
    if (!tokens) return false;
    const own = sessions.rows[0];
    const row = models.rows[0];
    if (
      sessions.rows.length !== 1 ||
      !own ||
      !("session" in own) ||
      own.session !== session ||
      own.agent !== hooks.id ||
      models.rows.length !== 1 ||
      !row ||
      !("model" in row) ||
      row.model !== tokens.model ||
      row.agent !== hooks.id
    )
      return false;
    if (hooks.promptUsage) {
      const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
      if (own.priced === "unpriced") {
        if (own.unpricedTokens !== total || own.estimatedCostMicros !== 0) return false;
      } else if (own.priced !== "estimated" || tokens.model === null || own.unpricedTokens !== 0)
        return false;
    }
    return [own, row, sessions.totals, models.totals].every(
      (value) =>
        value.turns === 1 &&
        value.input === tokens.input &&
        value.output === tokens.output &&
        value.cacheRead === tokens.cacheRead &&
        value.cacheWrite === tokens.cacheWrite &&
        value.reportedCostMicros === 0 &&
        (hooks.promptUsage
          ? value.priced === own.priced &&
            value.estimatedCostMicros === own.estimatedCostMicros &&
            value.unpricedTokens === own.unpricedTokens
          : value.priced === "estimated" || value.priced === "unpriced"),
    );
  }
  let measured = false;
  let mixed = false;
  let total: number | undefined;
  const expected = new Map<string | null, number>();
  if (hooks.reportsCost)
    for (const update of updates) {
      if (update.sessionUpdate === "config_option_update") {
        const next = modelOptions(update, plainText)?.current?.id ?? null;
        if (next !== model) {
          mixed = !measured;
          model = next;
          measured = false;
        }
      }
      const cost = update.cost;
      if (update.sessionUpdate !== "usage_update" || !isFields(cost)) continue;
      const amount =
        "currency" in cost ? (cost.currency === "USD" ? cost.amount : undefined) : cost.usd;
      if (
        typeof amount !== "number" ||
        !Number.isFinite(amount) ||
        amount < (total ?? 0) ||
        amount === total
      )
        continue;
      const delta = Number(dollarMicros(amount) - dollarMicros(total ?? 0));
      let key = mixed ? null : model;
      if (expected.size === 32 && !expected.has(key)) {
        key = null;
        if (!expected.has(null)) {
          const last = [...expected.keys()].at(-1)!;
          expected.set(null, expected.get(last)!);
          expected.delete(last);
        }
      }
      expected.set(key, (expected.get(key) ?? 0) + delta);
      measured = true;
      mixed = false;
      total = amount;
    }
  if (total === undefined)
    return (
      !models.rows.length &&
      !sessions.rows.length &&
      models.totals.turns === 0 &&
      sessions.totals.turns === 0
    );
  const matches = (row: Report["totals"], cost: number) =>
    row.turns === 1 &&
    row.reportedCostMicros === cost &&
    row.priced === "reported" &&
    row.input === 0 &&
    row.output === 0 &&
    row.cacheRead === 0 &&
    row.cacheWrite === 0;
  const own = sessions.rows[0];
  if (
    sessions.rows.length !== 1 ||
    !own ||
    !("session" in own) ||
    own.session !== session ||
    own.agent !== hooks.id ||
    models.rows.length !== expected.size
  )
    return false;
  for (const row of models.rows) {
    if (
      !("model" in row) ||
      row.agent !== hooks.id ||
      !expected.has(row.model) ||
      !matches(row, expected.get(row.model)!)
    )
      return false;
    expected.delete(row.model);
  }
  return [own, models.totals, sessions.totals].every((row) =>
    matches(row, Number(dollarMicros(total))),
  );
}

export function freshAcpLimits(
  reading: AgentLimits,
  started: number,
  ended: number,
  isolated: boolean,
) {
  return (
    isolated &&
    reading.state === "ok" &&
    reading.readAt !== null &&
    reading.readAt >= started &&
    reading.readAt <= ended &&
    !!reading.limits?.windows.length &&
    !reading.spendReset
  );
}

async function checkPlan(
  hooks: AcpHooks,
  signal: AbortSignal,
  out: (line: string) => void,
  env?: NodeJS.ProcessEnv,
) {
  const environment = env
    ? () =>
        readLoginShellEnvironment({
          shell: env.SHELL ?? "/bin/sh",
          env,
          folder: env.HOME!,
          clock: systemSessionClock,
        })
    : loginShellReader;
  const adapter = acpAdapter(hooks);
  const limits = new PlanLimits({
    answer: () => true,
    adapters: [adapter],
    clock: systemSessionClock,
    environment,
    check: async () => adapter.check({ clean: plainText, env: await environment(), signal }),
    log: () => {},
  });
  const close = () => void limits.close();
  signal.addEventListener("abort", close, { once: true });
  try {
    const started = Date.now();
    let reading = (await limits.list()).agents[0];
    if (!hooks.readLimits) {
      out("Skipped the plan read. The reader is unverified.");
      return reading.state === "missing";
    }
    while (reading.state === "waiting" && !signal.aborted)
      reading = (await limits.list()).agents[0];
    signal.throwIfAborted();
    if (reading.state !== "ok") return false;
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = await terminal.question(
        "Did the plan read leave conversations unchanged and start no MCP server or background service? [y/N] ",
        { signal },
      );
      return freshAcpLimits(reading, started, Date.now(), /^y(es)?$/iu.test(answer.trim()));
    } finally {
      terminal.close();
    }
  } finally {
    signal.removeEventListener("abort", close);
    await limits.close();
  }
}

export async function checkAcpUsage(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  hooks: AcpHooks,
  path: string,
  readEntries: () => Promise<readonly AcpLogged[]>,
  timing: Timing,
  signal: AbortSignal,
  out: (line: string) => void,
  env?: NodeJS.ProcessEnv,
  model?: string,
) {
  if (!(await checkPlan(hooks, signal, out, env))) {
    out("FAIL  Plan limits or read isolation");
    return false;
  }
  signal.throwIfAborted();
  if (!hooks.promptUsage && !hooks.promptTokens) out("Unverified  Prompt token counts");
  if (hooks.promptUsage)
    out("Unverified  Serving model, non-zero reasoning, resume and compaction");
  out("Skipped  Quota exhaustion and reset spending");
  if (!hooks.reportsCost) out("Unverified  Cumulative US dollar cost");
  if (!hooks.limitStop) out("Unverified  Structured quota stops");
  out("Skipped  Configuration inspection and title generation");
  out("One short turn spends real usage and may remain in the agent’s history.");
  view.applyEntities((await client.call("directory.subscribe", {})).entities);
  const { project } = await client.call("projects.add", { path });
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const mode = hooks.modes?.["full-access"] ? "full-access" : "ask";
  const session = await openSession(client, view, project.id, mode, timing, hooks.id, { model });
  await client.call("sessions.rename", { session, title: "ACP usage check" });
  const since = Date.now();
  const result = await checkedTurns(client, view, session, {
    timing,
    person: hooks.promptUsage
      ? { timing, signal, answer: (request, deadline) => answerUsageTrust(request, path, deadline) }
      : undefined,
  }).plain("usage", prompts.reply, checkReply);
  const entries = await readEntries();
  if (hooks === copilot) {
    const { openingRefusal, sessionModels } = await import("./copilot-check.ts");
    for (const line of sessionModels(entries)) out(line);
    const [reason] = openingRefusal(entries, session, view.itemsAfter(0), mode) ?? [];
    if (reason && view.state === "error") {
      for (const step of ["Short turn", "Session and model reports for the whole turn"])
        out(`unverified  ${step}: ${reason}`);
      return true;
    }
  }
  if (!result.passed) {
    out("FAIL  Short turn");
    return false;
  }
  const range = { agent: hooks.id, since, until: Date.now() + 1 };
  const sessions = await client.call("usage.report", { ...range, by: "session" });
  const models = await client.call("usage.report", { ...range, by: "model" });
  const passed = judgeAcpUsage(entries, hooks, session, sessions, models);
  out((passed ? "pass" : "FAIL") + "  Session and model reports for the whole turn");
  return passed;
}
