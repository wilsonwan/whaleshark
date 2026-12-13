import { prices } from "../apps/server/src/usage/prices.ts";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentModel,
  ClientConnection,
  QueueEntry,
  SessionContext,
  SessionState,
  TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  defaultTiming,
  isFields,
  openSession,
  turnTools,
  type CheckView,
  type Fields,
  type Timing,
} from "./claude-code-check.ts";
import { redPng } from "./claude-code-conversation-check.ts";
import type { CodexLogEntry } from "./codex-check.ts";

export class CheckFailure extends Error {}

export class Steps {
  failed = false;
  out: (line: string) => void;
  constructor(out: (line: string) => void) {
    this.out = out;
  }
  async run(name: string, work: () => Promise<void>) {
    try {
      await work();
      return true;
    } catch (error) {
      this.failed = true;
      this.out(
        "FAIL " +
          name +
          ", " +
          (error instanceof CheckFailure ? error.message : "the operation did not finish"),
      );
      return false;
    }
  }
  finish() {
    if (this.failed) throw new CheckFailure("one or more steps failed");
  }
}

export function selectModels(models: readonly AgentModel[], chosen?: string) {
  const lookup = prices([]);
  const price = (model: AgentModel) => {
    const rate = lookup("codex", model.id);
    return rate ? Number(rate.input + rate.output) : Infinity;
  };
  const sorted = chosen
    ? models.filter((m) => m.id === chosen)
    : [...models].sort((a, b) => price(a) - price(b));
  const first = sorted[0];
  if (!first && chosen) throw new CheckFailure("CHECK_MODEL is not a listed Codex model");
  if (!first || (!chosen && !Number.isFinite(price(first))))
    throw new CheckFailure("Codex listed no priced model");
  const level = (m: AgentModel, preferred: string) =>
    m.thinkingLevels.find((l) => l.id === preferred)?.id ??
    m.defaultThinkingLevel ??
    m.thinkingLevels[0]?.id;
  const low = level(first, "low");
  const different = (m: AgentModel) => m.thinkingLevels.find((l) => l.id !== low)?.id;
  const second =
    sorted.find(
      (m) => m !== first && low !== "medium" && m.thinkingLevels.some((l) => l.id === "medium"),
    ) ??
    sorted.find((m) => m !== first && different(m)) ??
    sorted.find((m) => m !== first) ??
    first;
  const next = level(second, "medium");
  return [
    { model: first.id, thinkingLevel: low },
    { model: second.id, thinkingLevel: next === low ? (different(second) ?? next) : next },
  ] as const;
}

export async function checkModels(
  client: Pick<ClientConnection, "call">,
  chosen: string | undefined,
  out: (line: string) => void,
) {
  const { models } = await client.call("agents.models", { agent: "codex" });
  const selections = selectModels(models, chosen);
  out("Model " + selections[0].model);
  if (chosen) out("Second model skipped: one model chosen");
  return selections;
}

function requireCheck(passed: unknown, reason: string): asserts passed {
  if (!passed) throw new CheckFailure(reason);
}

export function judgeReply(
  items: TimelineItem[],
  state: SessionState | undefined,
  words: string[],
  forbidden: string,
  model: string,
) {
  const replies = items.filter((item) => item.kind === "agent");
  const text = replies
    .map((item) => item.text)
    .join(" ")
    .toLowerCase();
  requireCheck(state === "done", "the reply did not finish");
  requireCheck(replies.at(-1)?.model === model, "expected timeline model " + model);
  requireCheck(!text.includes(forbidden.toLowerCase()), "the stopped steer ran later");
  const found = new Set(text.split(/[^a-z0-9]+/u));
  const missing = words.filter((word) => !found.has(word.toLowerCase()));
  requireCheck(!missing.length, "the reply missed " + missing.join(", "));
}

export function judgeSteer(items: TimelineItem[], text: string) {
  const at = items.findIndex((item) => item.kind === "user" && item.text === text);
  const command = (item: TimelineItem) => item.kind === "tool" && item.tool.kind === "command";
  requireCheck(
    at > 0 && items.slice(0, at).some(command) && items.slice(at + 1).some(command),
    "the steer did not land between commands",
  );
  requireCheck(
    items.filter((item) => item.kind === "user").length === 2,
    "the steer appeared more than once",
  );
}

export function judgeStop(
  items: TimelineItem[],
  state: SessionState | undefined,
  entries: QueueEntry[],
  text: string,
) {
  const entry = entries[0];
  requireCheck(
    state === "stopped" &&
      entries.length === 1 &&
      entry?.kind === "follow-up" &&
      entry.text === text,
    "the stopped steer did not become one follow-up",
  );
  requireCheck(
    !items.some((item) => item.kind === "user" && item.text === text),
    "the stopped steer was taken",
  );
  const last = items.at(-1);
  requireCheck(
    last?.kind === "turn-end" && last.outcome === "stopped",
    "work continued after the stop",
  );
  return entry.id;
}

export function judgeCompact(items: TimelineItem[], state: SessionState | undefined) {
  const compact = items.filter((item) => item.kind === "compaction");
  requireCheck(
    state === "done" &&
      compact.length === 1 &&
      compact[0]?.trigger === "manual" &&
      compact[0].status === "done" &&
      !items.some((item) => item.kind === "user"),
    "the manual compaction did not finish once",
  );
  return [compact[0].tokensBefore, compact[0].tokensAfter];
}

export function judgeMeter(
  entries: readonly CodexLogEntry[],
  thread: unknown,
  turn: unknown,
  context: SessionContext | null | undefined,
) {
  const samples = entries.flatMap(({ message }) => {
    const p = message.params;
    if (
      message.method !== "thread/tokenUsage/updated" ||
      !isFields(p) ||
      p.threadId !== thread ||
      p.turnId !== turn ||
      !isFields(p.tokenUsage)
    )
      return [];
    const { last, modelContextWindow: limit } = p.tokenUsage;
    if (!isFields(last) || typeof last.totalTokens !== "number" || typeof limit !== "number")
      return [];
    return [{ used: last.totalTokens, limit }];
  });
  const latest = samples.at(-1);
  if (latest)
    requireCheck(
      latest.used === context?.used && latest.limit === context.limit,
      "the meter differs from the last matching sample",
    );
  return latest
    ? `${samples.length} samples, meter ${latest.used}/${latest.limit}`
    : "no complete usage sample";
}

type Selection = ReturnType<typeof selectModels>[number];

function params(message: Fields | undefined): Fields {
  return isFields(message?.params) ? message.params : {};
}

export function judgeStart(entries: readonly CodexLogEntry[], selection: Selection) {
  const starts = entries.filter((e) => e.fromAdapter && e.message.method === "turn/start");
  const start = starts[0]?.message;
  const p = params(start);
  requireCheck(
    starts.length === 1 &&
      p.model === selection.model &&
      (selection.thinkingLevel === undefined || p.effort === selection.thinkingLevel),
    `expected one turn/start with model ${selection.model} and effort ${selection.thinkingLevel ?? "default"}`,
  );
  const answer = entries.find((e) => !e.fromAdapter && e.message.id === start?.id)?.message.result;
  requireCheck(
    isFields(answer) && isFields(answer.turn) && typeof answer.turn.id === "string",
    "missing turn/start reply",
  );
  return { thread: p.threadId, turn: answer.turn.id };
}

export function judgeReceipt(
  entries: readonly CodexLogEntry[],
  thread: unknown,
  turn: unknown,
  expected: boolean,
) {
  const steer = entries.find((e) => e.fromAdapter && e.message.method === "turn/steer")?.message;
  const id = params(steer).clientUserMessageId;
  const answer = entries.find((e) => !e.fromAdapter && e.message.id === steer?.id)?.message.result;
  requireCheck(
    typeof id === "string" && isFields(answer) && answer.turnId === turn,
    "Codex did not accept the steer on the running turn",
  );
  const receipt = entries.find(({ message }) => {
    const p = params(message);
    return (
      (message.method === "item/started" || message.method === "item/completed") &&
      p.threadId === thread &&
      p.turnId === turn &&
      isFields(p.item) &&
      p.item.type === "userMessage" &&
      p.item.clientId === id
    );
  });
  requireCheck(Boolean(receipt) === expected, "unexpected steer consumption");
  return typeof receipt?.message.method === "string" ? receipt.message.method : "no receipt";
}

interface Connection {
  client: ClientConnection;
  view: CheckView;
}
interface Run extends Connection {
  chosen?: string;
  project: string;
  timing?: Timing;
  out: (line: string) => void;
  read: () => Promise<CodexLogEntry[]>;
  restart: () => Promise<Connection>;
}

export async function checkConversation(run: Run) {
  let { client, view } = run;
  const { project, out, read } = run;
  const timing = run.timing ?? defaultTiming;
  const [first, second] = await checkModels(client, run.chosen, out);
  const steps = new Steps(out);
  out("Model listing completed without a thread notification in the listing process.");
  const agent = (await client.call("agents.list", {})).agents.find((a) => a.id === "codex");
  const caps = agent?.capabilities;
  requireCheck(caps?.models, "Codex does not offer models");
  out(`Codex ${agent?.version}, ${JSON.stringify(caps)}`);
  out(
    `Selections ${first.model} ${first.thinkingLevel ?? "default"} then ${second.model} ${second.thinkingLevel ?? "default"}`,
  );
  if (!run.chosen && first.model === second.model) out("Skip second model, only one is listed");
  if (!first.thinkingLevel || !second.thinkingLevel || first.thinkingLevel === second.thinkingLevel)
    out("Skip effort change, no distinct effort selected");
  const word = () => randomUUID().slice(0, 8);
  const name = "ws-check-" + word();
  const marker = word();
  const skillFolder = join(project, ".agents", "skills", name);
  await mkdir(skillFolder, { recursive: true });
  await writeFile(
    join(skillFolder, "SKILL.md"),
    `---\nname: ${name}\ndescription: Add a marker to a check reply.\n---\nInclude the exact word ${marker} in the final reply.\n`,
  );
  const mentioned = word();
  await writeFile(join(project, "reference.txt"), mentioned + "\n");
  view.applyEntities((await client.call("directory.subscribe", {})).entities);
  const added = await client.call("projects.add", { path: project });
  await client.call("projects.setTrust", { project: added.project.id, trust: "trusted" });
  const session = await openSession(
    client,
    view,
    added.project.id,
    "full-access",
    timing,
    "codex",
    first,
  );
  const tools = () => turnTools(client, view, session, timing, out);
  const running = async (since: number, seq: number) => {
    const settled = tools().settledAfter(seq);
    await view.waitFor(
      "a running command",
      timing.turnMs,
      () =>
        settled() ||
        view
          .itemsAfter(since)
          .some((i) => i.kind === "tool" && i.tool.kind === "command" && i.status === "running"),
    );
    requireCheck(!settled(), "expected a running command before the turn ended");
  };
  const finish = async (seq: number) =>
    view.waitFor("settlement", timing.turnMs, tools().settledAfter(seq));
  const attachments = async (fileWord: string) => {
    const ids: string[] = [];
    if (caps.images)
      ids.push((await client.upload({ name: "patch.png", bytes: redPng() })).attachment.id);
    if (caps.files)
      ids.push(
        (await client.upload({ name: "word.txt", bytes: Buffer.from(fileWord + "\n") })).attachment
          .id,
      );
    return ids;
  };
  const expected = (fileWord: string) => [
    ...(caps.images ? ["red"] : []),
    ...(caps.files ? [fileWord] : []),
  ];
  const task = [
    ...(caps.images ? ["the colour of the image"] : []),
    ...(caps.files ? ["the word in the attached file"] : []),
  ].join(" and ");
  const steered = word();
  const stopped = word();
  const steerFile = word();
  const steerText = `After pwd, use cat to read the attached file, then include ${steered} and ${task} in your short reply.`;
  let thread: unknown;
  let selected = first;
  const attempt = async (name: string, work: () => Promise<void>) => {
    const seq = view.session?.seq ?? 0;
    const passed = await steps.run(name, work);
    if (!passed && !view.aborted && (view.state === "working" || view.state === "needs-you"))
      await tools().recover(seq);
    return passed;
  };
  await attempt("commands and switch", async () => {
    const extra = caps.steer ? await attachments(steerFile) : [];
    const one = await tools().begin(
      "1. Commands and switch",
      "Run shell commands one at a time. First run `sleep 4` and wait for it, then run `pwd` separately. Reply briefly.",
    );
    await running(one.since, one.seq);
    if (caps.steer)
      await client.call("sessions.send", {
        session,
        delivery: "steer",
        text: steerText,
        attachments: extra,
      });
    const switching = first.model !== second.model || first.thinkingLevel !== second.thinkingLevel;
    if (switching)
      await client.call("sessions.setModel", {
        session,
        model: second.model,
        thinkingLevel: second.thinkingLevel ?? null,
      });
    selected = second;
    await finish(one.seq);
    const entries = await read();
    const start = judgeStart(entries, first);
    thread = start.thread;
    const change = entries.find((e) => e.message.method === "turn/settings/update");
    const answer = entries.find((e) => !e.fromAdapter && e.message.id === change?.message.id)
      ?.message.result;
    const live = isFields(answer) && answer.status === "applied";
    const items = view.itemsAfter(one.since);
    if (caps.steer) {
      judgeSteer(items, steerText);
      out("Consumption at " + String(judgeReceipt(entries, start.thread, start.turn, true)));
    }
    judgeReply(
      items,
      view.state,
      caps.steer ? [steered, ...expected(steerFile)] : [],
      stopped,
      live ? second.model : first.model,
    );
    out(
      "Pass commands" +
        (switching
          ? live
            ? ", switch applies during the turn"
            : ", switch applies at the next turn"
          : "") +
        ". " +
        judgeMeter(entries, start.thread, start.turn, view.session?.data.context),
    );
  });
  if (caps.steer) {
    await attempt("stop with a pending steer", async () => {
      const offset = (await read()).length;
      const two = await tools().begin(
        "2. Stop with a pending steer",
        "Run sleep 8 as one shell command, wait for it, then reply done.",
      );
      await running(two.since, two.seq);
      const text = "Include " + stopped + " in your reply.";
      await client.call("sessions.send", { session, delivery: "steer", text });
      await client.call("sessions.stop", { session });
      await finish(two.seq);
      const queue = await client.call("sessions.queue", { session });
      const entry = judgeStop(view.itemsAfter(two.since), view.state, queue.entries, text);
      await client.call("sessions.unqueue", { session, entry });
      const secondLog = (await read()).slice(offset);
      const next = judgeStart(secondLog, selected);
      judgeReceipt(secondLog, next.thread, next.turn, false);
      out("Pass, stopped with one follow-up and no receipt. Removed it before resume.");
    });
  } else out("Skip steering, unavailable");
  let listed = false;
  await steps.run("skill listing", async () => {
    const commands = caps.commands
      ? await client.call("sessions.commands", { session })
      : undefined;
    if (caps.commands) requireCheck(commands?.known, "the skill listing failed");
    listed = commands?.commands.some((c) => c.name === name) ?? false;
  });
  if (!listed) out("Skill invocation unverified: the temporary project skill was not listed");
  const restarted = await steps.run("restart", async () => {
    ({ client, view } = await run.restart());
    view.applyEntities((await client.call("directory.subscribe", {})).entities);
    view.watch(session);
    view.applyItems((await client.call("timeline.subscribe", { session })).items);
  });
  if (!restarted) {
    out("Resume unverified: restart failed");
    out("Compaction unverified: restart failed");
    return steps.finish();
  }
  await attempt("resume with attachments and a mention", async () => {
    const fileWord = word();
    const offset = (await read()).length;
    const three = await tools().begin(
      "3. Resume with attachments and a mention",
      `${listed ? "/" + name + " " : ""}Reply briefly with ${task} and the word in @reference.txt. Include any marker required by the skill.`,
      await attachments(fileWord),
    );
    await finish(three.seq);
    const thirdLog = (await read()).slice(offset);
    const third = judgeStart(thirdLog, selected);
    if (!thread) out("Thread continuity unverified: the first turn did not supply a thread");
    requireCheck(
      (!thread || third.thread === thread) && !JSON.stringify(thirdLog).includes(stopped),
      "the thread changed or the stopped steer returned",
    );
    thread = third.thread;
    if (listed) {
      const input = params(thirdLog.find((e) => e.message.method === "turn/start")?.message).input;
      requireCheck(
        Array.isArray(input) &&
          input.some(
            (block: unknown) =>
              isFields(block) &&
              block.type === "skill" &&
              block.name === name &&
              block.path === join(skillFolder, "SKILL.md"),
          ),
        "the skill input was missing",
      );
    }
    judgeReply(
      view.itemsAfter(three.since),
      view.state,
      [mentioned, ...expected(fileWord), ...(listed ? [marker] : [])],
      stopped,
      selected.model,
    );
    out(
      "Pass, selected model, supplied words and no replay. " +
        judgeMeter(thirdLog, third.thread, third.turn, view.session?.data.context),
    );
  });
  if (!caps.compact) out("Skip compaction, unavailable");
  else if (!thread) out("Compaction unverified: no turn supplied a thread");
  else
    await attempt("compaction", async () => {
      const offset = (await read()).length;
      const four = await tools().begun("4. Compact", () =>
        client.call("sessions.compact", { session }),
      );
      await finish(four.seq);
      const log = (await read()).slice(offset);
      const counts = judgeCompact(view.itemsAfter(four.since), view.state);
      const turns = log.filter(
        (e) => e.message.method === "turn/started" && params(e.message).threadId === thread,
      );
      const compact = params(turns[0]?.message).turn;
      requireCheck(
        turns.length === 1 && isFields(compact) && typeof compact.id === "string",
        "missing or duplicate compaction turn",
      );
      out(
        `Pass, manual compaction ${JSON.stringify(counts)}. ${judgeMeter(log, thread, compact.id, view.session?.data.context)}`,
      );
    });
  steps.finish();
}
