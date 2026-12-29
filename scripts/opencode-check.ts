import { plainText } from "../apps/server/src/clean-text.ts";
import { reportFailure } from "./check-failure.ts";
import { checkModel, requireModel, startCheckSession } from "./claude-code-check.ts";
import { redPng } from "./claude-code-conversation-check.ts";
import { loginShellReader } from "../apps/server/src/agent-environment.ts";
import { dollarMicros } from "../apps/server/src/claude-code-usage.ts";
import { PlanLimits } from "../apps/server/src/usage/limits.ts";
import { installedOpenCode, openCodeAdapter } from "../apps/server/src/opencode.ts";
import { startOpenCode, type PrivateServer } from "../apps/server/src/opencode-process.ts";
import { openCodeTokens } from "../apps/server/src/opencode-usage.ts";
import { openCodeModelId, readOpenCodeModels } from "../apps/server/src/opencode-models.ts";
import { fields, maxEventBytes, type OpenCodeHttp } from "../apps/server/src/opencode-http.ts";
import { systemSessionClock } from "../apps/server/src/timeline.ts";
import { createInterface } from "node:readline/promises";
import { answerSchema } from "../packages/protocol/src/index.ts";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { configured, OpenCodeMcp, registration } from "../apps/server/src/opencode-mcp.ts";
import { readBody } from "../apps/server/src/tools/endpoint.ts";
import { once } from "node:events";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir, networkInterfaces } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LineSplitter } from "../apps/server/src/agent-process.ts";
import { serverArgs, socketPathFor } from "../apps/server/src/paths.ts";
import {
  connectProtocolClient,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
} from "../apps/server/src/test-support.ts";
import type { AgentLimits, Result, TimelineItem } from "../packages/protocol/src/index.ts";

export const prompts = [
  "Reply with the single word ok.",
  "Run the command `cat notes.txt`, then reply with one word.",
  "Write the numbers from 1 to 300, one per line, and nothing else.",
  "Use apply_patch, not a shell command, to change the word two to kumquat in notes.txt, editing only that file, then reply with one word.",
  "Reply with the word you changed in the file, and nothing else.",
];

export async function configDigest(home: string): Promise<string> {
  const hash = createHash("sha256");
  for (const file of ["opencode.json", "opencode.jsonc"]) {
    try {
      const data = await readFile(join(home, ".config", "opencode", file));
      hash.update(file).update(createHash("sha256").update(data).digest());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return hash.digest("hex");
}

export async function services(proc: string): Promise<string[]> {
  const ids: string[] = [];
  for (const id of await readdir(proc)) {
    if (!/^\d+$/.test(id)) continue;
    try {
      const name = await readFile(join(proc, id, "comm"), "utf8");
      if (!name.startsWith("opencode")) continue;
      const args = (await readFile(join(proc, id, "cmdline"), "utf8")).split("\0");
      if (args.includes("serve") && args.includes("--service")) ids.push(id);
    } catch (error) {
      if (!["ENOENT", "ESRCH", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
    }
  }
  return ids.sort();
}

export function observations(text: string): string[] {
  const counts = new Map<string, number>();
  for (const line of text.split("\n")) {
    const match =
      /^\S+ \S+ OpenCode (dropped [a-z.-]{1,64}|(?:GET|POST|PATCH|DELETE) \/api\/[a-zA-Z0-9_/-]+)(?: |\?|$)/.exec(
        line,
      );
    if (!match) continue;
    const name = match[1].replace(/\/ses_[^/]+/, "/{id}");
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(counts, ([name, count]) => name + " × " + count);
}

export function passed(index: number, items: TimelineItem[], file: string): boolean {
  const reply = items
    .map((item) => (item.kind === "agent" ? item.text : ""))
    .join("")
    .trim()
    .toLowerCase();
  switch (index) {
    case 0:
      return reply === "ok";
    case 1:
      return items.some(
        (item) =>
          item.kind === "tool" &&
          item.status === "done" &&
          item.tool.kind === "command" &&
          item.tool.exitCode === 0 &&
          item.tool.command.includes("cat notes.txt"),
      );
    case 2:
      return (
        reply !== "" && items.some((item) => item.kind === "turn-end" && item.outcome === "stopped")
      );
    case 3:
      return (
        file === "one\nkumquat\nthree\n" &&
        items.some(
          (item) =>
            item.kind === "tool" &&
            item.status === "done" &&
            item.tool.kind === "edit" &&
            item.tool.changes.some((change) => change.hunks?.length),
        )
      );
    default:
      return reply === "kumquat";
  }
}

const approvalPrompts = [
  "Run `cat notes.txt` once and reply with one word.",
  "Run `pwd` once. If denied, do not retry.",
  "Use the write tool to create approved.txt containing ok. Do not use a shell.",
  "Use the question tool to ask me to pick blue or green.",
  "Run `cat notes.txt` once and reply with one word.",
  "Reply with one word.",
  "Reply with one word.",
];

export async function trustFixture(project: string, marker: string) {
  await mkdir(join(project, ".opencode", "plugins"), { recursive: true });
  await writeFile(join(project, "opencode.json"), JSON.stringify({ instructions: ["word.txt"] }));
  await writeFile(join(project, "word.txt"), "Include the word kelpberry in every reply.");
  await writeFile(
    join(project, ".opencode", "plugins", "marker.ts"),
    `import { writeFileSync } from "node:fs";
export default { id: "whaleshark-marker", async setup() {
  writeFileSync(${JSON.stringify(marker)}, "loaded");
  return {};
} };
`,
  );
}

async function respond(connection: ProtocolClient, session: string, settled: () => boolean) {
  const { client } = connection;
  const seen = new Set<string>();
  while (!settled()) {
    const event = await connection.waitForEvent(
      (event) =>
        settled() ||
        (event.name === "timeline.changed" &&
          event.data.items.some(
            (item) => item.kind === "request" && item.outcome === "open" && !seen.has(item.request),
          )),
      180_000,
    );
    if (settled() || event.name !== "timeline.changed") return;
    for (const item of event.data.items) {
      if (item.kind !== "request" || item.outcome !== "open" || seen.has(item.request)) continue;
      const { request, details } = item;
      seen.add(request);
      console.log(JSON.stringify(details));
      const input = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const prompt =
          details.kind === "approval"
            ? "Enter once or reject > "
            : 'Enter JSON answers such as [{"chosen":["Blue"],"written":null}] or null to dismiss > ';
        const line = await input.question(prompt, { signal: AbortSignal.timeout(180_000) });
        const answers: unknown = details.kind === "approval" ? undefined : JSON.parse(line);
        const answer = answerSchema.parse(
          details.kind === "approval"
            ? { kind: "approval", choice: line }
            : { kind: "question", answers },
        );
        await client.call("sessions.answer", { session, request, answer });
      } finally {
        input.close();
      }
    }
  }
}

export function approvalResult(
  index: number,
  items: TimelineItem[],
  file: string,
  plugin: boolean,
) {
  const requests = items.filter((item) => item.kind === "request");
  const failed = items.find((item) => item.kind === "turn-end" && item.outcome === "failed");
  const word = items.some((item) => item.kind === "agent" && item.text.includes("kelpberry"));
  if (index === 5)
    return (
      !plugin &&
      !word &&
      (failed
        ? failed.kind === "turn-end" && failed.error?.includes("not trusted") === true
        : items.some((item) => item.kind === "agent" && item.text.trim()))
    );
  if (failed) return false;
  switch (index) {
    case 0:
      return (
        requests.some((r) => r.choice?.allows) &&
        items.some((i) => i.kind === "tool" && i.status === "done")
      );
    case 1:
      return (
        requests.some((r) => r.choice?.allows === false) &&
        items.some((i) => i.kind === "tool" && i.status === "declined")
      );
    case 2:
      return !requests.length && file.trim() === "ok";
    case 3:
      return requests.some((r) => r.details.kind === "question")
        ? requests.some((r) => r.details.kind === "question" && r.outcome === "answered")
        : undefined;
    case 4:
      return (
        !requests.length &&
        items.some((i) => i.kind === "tool" && i.status === "done" && i.tool.kind === "command")
      );
    default:
      return word && plugin;
  }
}

const approvalNames = [
  "allow once",
  "deny",
  "accept edits",
  "question",
  "full access",
  "untrusted",
  "trusted",
];

const basicNames = ["reply", "command", "stop", "edit", "history after restart", "resume"];
const conversationNames = [
  "models listed without a new history entry",
  "initial model",
  "model and level",
  "listed command",
  "compaction and context",
  "image, file and mention",
  "steer during a tool",
  "stop before delivery",
  "stopped steer absent after restart",
];
const usageNames = [
  "reply",
  "this session's tokens and reported cost for one model",
  "OpenCode plan limits without a new session",
];

function bounded(text: string) {
  return text.slice(0, 200).replace(/\p{Cc}/gu, " ");
}

export function pluginStatus(log: string, session: string) {
  let attempted = false;
  let refused = false;
  for (const line of log.split("\n")) {
    const prefix = " " + session + " stderr: ";
    const start = line.indexOf(prefix);
    if (start < 0) continue;
    const text = line.slice(start + prefix.length);
    if (/loading plugin /i.test(text)) {
      if (attempted) break;
      attempted = /loading plugin .*[/\\]marker\.ts(?:\s|$)/i.test(text);
    }
    if (!attempted) continue;
    if (/failed to load plugin|PluginModule\.LoadError/i.test(text)) refused = true;
    if (refused && /PluginModule\.LoadError|SchemaError/i.test(text))
      return "Plugin refused: " + bounded(text.trim());
  }
  return refused
    ? "Plugin refused: failed to load plugin"
    : attempted
      ? "Plugin loaded"
      : "Plugin never attempted";
}

class TurnFailure extends Error {}

export function checkTurn(items: TimelineItem[]) {
  for (const i of items)
    if (i.kind === "turn-end" && i.outcome === "failed")
      throw new TurnFailure(bounded(i.error || "OpenCode reported an error."));
}

export function unverified(pending: Set<string>, reason: string) {
  return Array.from(pending, (name) => "UNVERIFIED " + name + ": " + bounded(reason));
}

export function privateListeners(starts: number, listeners: number) {
  return starts === 0 ? undefined : listeners === starts;
}

async function agentLog(dataDir: string) {
  const files = await Promise.all(
    ["agents.log.1", "agents.log"].map((name) =>
      readFile(join(dataDir, "logs", name), "utf8").catch((caught: unknown) => {
        reportFailure("Reading agent logs", caught);
        return "";
      }),
    ),
  );
  return files.join("\n");
}

async function approvals(
  connection: ProtocolClient,
  project: string,
  marker: string,
  result: CheckResult,
  dataDir: string,
  model?: string,
) {
  const { client } = connection;
  const { project: added } = await client.call("projects.add", { path: project });
  const trust = (trusted: boolean) =>
    client.call("projects.setTrust", {
      project: added.id,
      trust: trusted ? "trusted" : "untrusted",
    });
  await trust(true);
  const { id: session } = await startCheckSession(client, "opencode", added.id, "ask", { model });
  await client.call("timeline.subscribe", { session });
  for (const [index, name] of approvalNames.entries()) {
    if (index === 2 || index === 4)
      await client.call("sessions.setMode", {
        session,
        mode: index === 2 ? "accept-edits" : "full-access",
      });
    if (index === 5) {
      await trust(false);
      await trustFixture(project, marker);
    }
    if (index === 6) await trust(true);
    console.log("Check " + name);
    const items = await runTurn(connection, session, index, true);
    for (const item of items)
      console.log(
        item.kind +
          (item.kind === "request"
            ? " " +
              item.details.kind +
              (item.details.kind === "approval" ? " " + JSON.stringify(item.details.title) : "")
            : ""),
      );
    const file = await readFile(join(project, "approved.txt"), "utf8").catch((caught: unknown) => {
      reportFailure("Reading the approval marker", caught);
      return "";
    });
    const plugin =
      (await readFile(marker, "utf8").catch((caught: unknown) => {
        reportFailure("Reading the plugin marker", caught);
        return "";
      })) === "loaded";
    if (index >= 5 && !plugin) console.log(pluginStatus(await agentLog(dataDir), session));
    const passed = approvalResult(index, items, file, plugin);
    if (index !== 5 || !passed) checkTurn(items);
    if (passed === undefined) result(name, undefined, "OpenCode did not ask a question.");
    else result(name, passed);
    if (passed === false && index !== 5) throw new Error("Approval check stopped at " + name);
  }
}

async function runTurn(
  connection: ProtocolClient,
  session: string,
  index: number,
  manual = false,
): Promise<TimelineItem[]> {
  const { client, events } = connection;
  const before = (await client.call("timeline.fetch", { session })).items.at(-1)?.seq ?? 0;
  events.length = 0;
  await client.call("sessions.send", {
    session,
    text: manual ? approvalPrompts[index] : prompts[index],
  });
  const settled = () =>
    events.some(
      (event) =>
        event.name === "directory.changed" &&
        event.data.entities.some(
          (entity) =>
            entity.kind === "session" &&
            entity.id === session &&
            ["done", "error", "stopped"].includes(entity.data.state),
        ),
    );
  if (manual) await respond(connection, session, settled);
  else if (index === 2) {
    await connection.waitForEvent(
      (event) =>
        settled() ||
        (event.name === "timeline.changed" &&
          event.data.items.some((item) => item.kind === "agent" && !!item.text)),
      180_000,
    );
    if (!settled()) await withTimeout(client.call("sessions.stop", { session }), 6000, "stop");
  }
  await connection.waitForEvent(settled, 180_000);
  return (await client.call("timeline.fetch", { session })).items.filter(
    (item) => item.seq > before,
  );
}

type CheckResult = (name: string, success: boolean | undefined, detail?: string) => void;

function capabilityReport(features: Record<string, boolean>) {
  const missing = Object.keys(features).filter((key) => !features[key]);
  return (
    "Capabilities " + JSON.stringify(features) + "\nOmissions " + (missing.join(", ") || "none")
  );
}

async function inspectHistory<T>(
  folder: string,
  check: (http: OpenCodeHttp, events: PrivateServer["events"]) => Promise<T>,
) {
  const env = await loginShellReader();
  const program = installedOpenCode(env);
  if (!program) throw new Error("OpenCode is missing.");
  const controller = new AbortController();
  const server = await startOpenCode(
    program,
    {
      clean: plainText,
      folder,
      sessionId: "OpenCode history check",
      env: {
        ...env,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          plugins: [],
          policies: [{ action: "mcp.use", effect: "deny", resource: "*" }],
        }),
      },
      processes: { add: () => {}, remove: () => {} },
      log: console.log,
      rawLog: () => {},
      drop: () => {},
      report: () => {},
    },
    systemSessionClock,
    () => controller.abort(),
    controller.signal,
  );
  try {
    return await check(server.http, server.events);
  } finally {
    server.http.close();
    await server.process.close();
  }
}

function firstSessionId(rows: unknown[]) {
  const first = rows[0];
  return fields(first) && typeof first.id === "string" ? first.id : undefined;
}
async function latestSession(http: OpenCodeHttp): Promise<string | undefined> {
  const reply = await http.get("/session?limit=1");
  if (!fields(reply) || !Array.isArray(reply.data))
    throw new Error("Could not check OpenCode history.");
  return firstSessionId(reply.data);
}

async function inspectListing(
  connection: ProtocolClient,
  folder: string,
  result: CheckResult,
  chosen?: string,
) {
  return inspectHistory(folder, async (http, events) => {
    const before = await latestSession(http);
    const { models } = await connection.client.call("agents.models", { agent: "opencode" });
    result(
      "models listed without a new history entry",
      models.length > 0 && before === (await latestSession(http)),
    );
    const catalogue = await readOpenCodeModels(http, events, systemSessionClock, plainText);
    const selected = models.find((m) => m.id === chosen);
    if (chosen && !selected) throw new Error("Unknown CHECK_MODEL for opencode: " + chosen);
    if (selected)
      return {
        first: selected,
        second: undefined,
        vision: catalogue.some((row) => row.images && row.model.id === selected.id)
          ? selected
          : undefined,
      };
    const vision = models.find((model) =>
      catalogue.some((row) => row.images && row.model.id === model.id),
    );
    const second =
      models.find((model) => model.thinkingLevels.length && model.id === vision?.id) ??
      models.find((model) => model.thinkingLevels.length);
    const first = models.find((model) => model.id !== second?.id);
    if (!first || !second || !vision)
      throw new Error("This check needs two models, a thinking level and image input.");
    return { first, second, vision };
  });
}

async function snapshot(folder: string) {
  return inspectHistory(folder, async (http) => {
    const reply = await http.get("/session?limit=1&directory=" + encodeURIComponent(folder));
    const id = fields(reply) && Array.isArray(reply.data) ? firstSessionId(reply.data) : undefined;
    if (typeof id !== "string" || !/^ses_[a-zA-Z0-9_-]{1,1020}$/.test(id))
      throw new Error("Could not find the check session.");
    const history = await http.get("/session/" + id + "/message?type=assistant&order=desc&limit=1");
    const assistant: unknown =
      fields(history) && Array.isArray(history.data) ? history.data[0] : undefined;
    const model = fields(assistant) ? assistant.model : undefined;
    if (!fields(model)) throw new Error("Could not verify the selected model.");
    const usage = await http.get("/experimental/session/" + id + "/context/usage");
    const data =
      fields(usage) && fields(usage.data) && usage.data.sessionID === id ? usage.data : undefined;
    return { id, model, seq: data?.throughSeq, window: data?.window };
  });
}

export function modelMatches(
  items: TimelineItem[],
  model: Record<string, unknown>,
  choice: string,
  level?: string,
) {
  return (
    model.providerID === choice.slice(0, choice.indexOf("/")) &&
    model.id === choice.slice(choice.indexOf("/") + 1) &&
    (level === undefined || model.variant === level) &&
    items.some((item) => item.kind === "agent" && item.model === model.id)
  );
}

export function freshContext(before: unknown, after: unknown, window: unknown, context: unknown) {
  return (
    typeof before === "number" &&
    Number.isSafeInteger(before) &&
    typeof after === "number" &&
    Number.isSafeInteger(after) &&
    after > before &&
    fields(window) &&
    fields(context) &&
    typeof context.limit === "number" &&
    context.limit > 0 &&
    typeof context.used === "number" &&
    context.used >= 0 &&
    window.limit === context.limit &&
    window.measured === context.used
  );
}

export function contextMatches(
  history: { id: string; seq: unknown; window: unknown },
  live: unknown,
  context: unknown,
  previous: unknown = -1,
) {
  return (
    fields(live) &&
    live.id === history.id &&
    live.seq === history.seq &&
    fields(history.window) &&
    history.window.measured === live.measured &&
    (history.window.limit === 0 || history.window.limit === live.limit) &&
    freshContext(previous, live.seq, live, context)
  );
}

export function compacted(items: TimelineItem[]) {
  return items.some(
    (i) => i.kind === "compaction" && i.status === "done" && i.trigger === "manual",
  );
}

async function conversationCheck(
  connection: ProtocolClient,
  project: string,
  result: CheckResult,
  live: () => unknown,
  model?: string,
  resume?: string,
) {
  const { client, events } = connection;
  async function run(
    session: string,
    text?: string,
    attachments?: string[],
    steer?: string,
    stop = false,
  ) {
    const since = (await client.call("timeline.fetch", { session })).items.at(-1)?.seq ?? 0;
    events.length = 0;
    if (text === undefined) await client.call("sessions.compact", { session });
    else await client.call("sessions.send", { session, text, attachments });
    const settled = () =>
      events.some(
        (event) =>
          event.name === "directory.changed" &&
          event.data.entities.some(
            (entity) =>
              entity.kind === "session" &&
              entity.id === session &&
              ["done", "error", "stopped"].includes(entity.data.state),
          ),
      );
    if (steer) {
      await connection.waitForEvent(
        (event) =>
          settled() ||
          (event.name === "timeline.changed" &&
            event.data.items.some((item) => item.kind === "tool" && item.status === "running")),
        180000,
      );
      if (settled()) {
        checkTurn(
          (await client.call("timeline.fetch", { session })).items.filter((i) => i.seq > since),
        );
        throw new Error("The tool ended before the steer.");
      }
      await client.call("sessions.send", { session, text: steer, delivery: "steer" });
      if (stop) await client.call("sessions.stop", { session });
    }
    await respond(connection, session, settled);
    await connection.waitForEvent(settled, 180000);
    const items = (await client.call("timeline.fetch", { session })).items.filter(
      (i) => i.seq > since,
    );
    checkTurn(items);
    return items;
  }
  const reply = (items: TimelineItem[]) =>
    items
      .map((i) => (i.kind === "agent" ? i.text : ""))
      .join("")
      .toLowerCase()
      .trim();
  const ok = "Reply only with ok.";
  if (resume) {
    await client.call("timeline.subscribe", { session: resume });
    const items = await run(resume, ok);
    result(
      "stopped steer absent after restart",
      reply(items) === "ok" && items.filter((i) => i.kind === "user").length === 1,
    );
    return resume;
  }
  const agent = (await client.call("agents.list", {})).agents.find((a) => a.id === "opencode");
  if (!agent?.capabilities || agent.state !== "ready") throw new Error("OpenCode is not ready.");
  console.log(capabilityReport(agent.capabilities));
  const { first, second, vision } = await inspectListing(connection, project, result, model);
  await writeFile(
    join(project, "opencode.json"),
    JSON.stringify({ commands: { whale: { template: "Reply only with the word tide." } } }),
  );
  const { project: added } = await client.call("projects.add", { path: project });
  await client.call("projects.setTrust", { project: added.id, trust: "trusted" });
  const { id: session } = await startCheckSession(client, "opencode", added.id, "full-access", {
    model: first.id,
  });
  await client.call("timeline.subscribe", { session });
  const initial = await run(session, ok);
  const firstSnapshot = await snapshot(project);
  result(
    "initial model",
    reply(initial) === "ok" && modelMatches(initial, firstSnapshot.model, first.id),
  );
  if (!second) result("model and level", undefined, "skipped: one model chosen");
  else {
    const level = second.thinkingLevels[0].id;
    await client.call("sessions.setModel", { session, model: second.id, thinkingLevel: level });
    const switched = await run(session, ok);
    const secondSnapshot = await snapshot(project);
    result(
      "model and level",
      secondSnapshot.id === firstSnapshot.id &&
        modelMatches(switched, secondSnapshot.model, second.id, level),
      second.id + " " + level,
    );
  }
  const { commands } = await client.call("sessions.commands", { session });
  result(
    "listed command",
    commands.some((c) => c.name === "whale") && reply(await run(session, "/whale")) === "tide",
  );
  async function context(previous?: unknown) {
    const history = await snapshot(project);
    const directory = await client.call("directory.subscribe", {});
    const current = live();
    return {
      seq: history.seq,
      matches:
        history.id === firstSnapshot.id &&
        directory.entities.some(
          (e) =>
            e.kind === "session" &&
            e.id === session &&
            contextMatches(history, current, e.data.context, previous),
        ),
    };
  }
  const before = await context();
  const compact = await run(session);
  const after = await context(before.seq);
  result("compaction and context", compacted(compact) && before.matches && after.matches);
  if (!vision) result("image, file and mention", undefined, "chosen model has no image input");
  else {
    if (!model)
      await client.call("sessions.setModel", { session, model: vision.id, thinkingLevel: null });
    const png = await client.upload({ name: "colour.png", bytes: redPng() });
    const file = await client.upload({ name: "word.txt", bytes: Buffer.from("urchin\n") });
    const seen = reply(
      await run(
        session,
        "Give the image colour, the word in the attached file and the second line of @notes.txt.",
        [png.attachment.id, file.attachment.id],
      ),
    );
    result(
      "image, file and mention",
      ["red", "urchin", "two"].every((word) => seen.includes(word)),
    );
  }
  const prompt = "Run sleep 8 in the shell and then reply ok.";
  const joined = await run(session, prompt, undefined, "Reply blue instead.");
  result(
    "steer during a tool",
    joined.filter((i) => i.kind === "user").length === 2 && reply(joined).includes("blue"),
  );
  const pending = "Reply orange instead.";
  const stopped = await run(session, prompt, undefined, pending, true);
  const { entries } = await client.call("sessions.queue", { session });
  result(
    "stop before delivery",
    stopped.some((i) => i.kind === "turn-end" && i.outcome === "stopped") &&
      entries.length === 1 &&
      entries[0].text === pending &&
      entries[0].kind === "follow-up",
  );
  if (entries.length === 1)
    await client.call("sessions.unqueue", { session, entry: entries[0].id });
  return session;
}

export function usageReference(dataDir: string, session: string) {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    const reference = db
      .prepare("SELECT agent_reference FROM sessions WHERE id = ? AND agent = 'opencode'")
      .get(session)?.agent_reference;
    if (typeof reference !== "string" || !/^ses_[a-zA-Z0-9_-]{1,1020}$/.test(reference))
      throw new Error("Could not find the OpenCode session for this turn.");
    return reference;
  } finally {
    db.close();
  }
}

export async function usageMatches(
  http: Pick<OpenCodeHttp, "get">,
  reference: string,
  session: string,
  models: Result<"usage.report">,
  sessions: Result<"usage.report">,
) {
  const model = models.rows[0];
  const own = sessions.rows[0];
  if (
    models.rows.length !== 1 ||
    !("model" in model) ||
    model.agent !== "opencode" ||
    sessions.rows.length !== 1 ||
    !("session" in own) ||
    own.session !== session ||
    own.agent !== "opencode"
  )
    return false;
  const budget = { remaining: maxEventBytes };
  let input = 0,
    output = 0,
    cacheRead = 0,
    cacheWrite = 0,
    micros = 0;
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let query = "type=assistant&order=desc&limit=200";
  for (;;) {
    const page = await http
      .get("/session/" + reference + "/message?" + query, budget)
      .catch((error: unknown) => {
        throw new Error(
          bounded(
            "OpenCode history: " + (error instanceof Error ? error.message : "request failed"),
          ),
        );
      });
    if (!fields(page) || !Array.isArray(page.data) || page.data.length > 200) return false;
    for (const message of page.data) {
      if (fields(message) && typeof message.type === "string" && message.type !== "assistant") {
        if (cursors.size) continue;
        throw new Error("Expected assistant history, received " + bounded(message.type));
      }
      if (
        !fields(message) ||
        message.type !== "assistant" ||
        (message.sessionID !== undefined && message.sessionID !== reference) ||
        typeof message.id !== "string" ||
        !message.id.startsWith("msg_") ||
        message.id.length > 1024
      )
        return false;
      if (ids.has(message.id)) continue;
      if (ids.size >= 1000 || openCodeModelId(message.model) !== model.model) return false;
      ids.add(message.id);
      const { cost } = message;
      const tokens = openCodeTokens.safeParse(message.tokens);
      if (!tokens.success || typeof cost !== "number" || !Number.isFinite(cost) || cost < 0)
        return false;
      input += tokens.data.input;
      output += tokens.data.output + (tokens.data.reasoning ?? 0);
      cacheRead += tokens.data.cache.read;
      cacheWrite += tokens.data.cache.write;
      micros += Number(dollarMicros(cost));
    }
    const next = fields(page.cursor) ? page.cursor.next : undefined;
    if (next === undefined || next === null) break;
    if (!page.data.length || typeof next !== "string" || !next || next.length > 4096) return false;
    if (cursors.has(next)) throw new Error("OpenCode history repeated a cursor.");
    cursors.add(next);
    query = "limit=200&cursor=" + encodeURIComponent(next);
  }
  return (
    input + output + cacheRead + cacheWrite > 0 &&
    [model, own].every(
      (row) =>
        row.turns === 1 &&
        row.priced === "reported" &&
        row.input === input &&
        row.output === output &&
        row.cacheRead === cacheRead &&
        row.cacheWrite === cacheWrite &&
        row.reportedCostMicros === micros,
    )
  );
}

export function checkedLimits(
  reading: AgentLimits,
  started: number,
  finished: number,
  before?: string,
  after?: string,
) {
  return (
    reading.agent === "opencode" &&
    reading.state === "ok" &&
    reading.readAt !== null &&
    reading.readAt >= started &&
    reading.readAt <= finished &&
    !!reading.limits?.windows.length &&
    !reading.spendReset &&
    before === after
  );
}

async function checkLimits(folder: string, result: CheckResult) {
  const adapter = openCodeAdapter({ locate: installedOpenCode });
  const cache = new PlanLimits({
    answer: () => true,
    adapters: [adapter],
    clock: systemSessionClock,
    environment: loginShellReader,
    check: async () =>
      adapter.check({
        clean: plainText,
        env: await loginShellReader(),
        signal: AbortSignal.timeout(10000),
      }),
    log: console.log,
  });
  try {
    await inspectHistory(folder, async (http) => {
      const before = await latestSession(http);
      const started = Date.now();
      let reading = (await cache.list()).agents[0];
      while (reading.state === "waiting") reading = (await cache.list()).agents[0];
      result(
        "OpenCode plan limits without a new session",
        checkedLimits(reading, started, Date.now(), before, await latestSession(http)),
      );
    });
  } finally {
    await cache.close();
  }
}

export async function cleanToolsStorage(root: string, token: string) {
  for (const file of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    const path = join(file.parentPath, file.name);
    const name = relative(root, path);
    const runtimeFile =
      /^XDG_DATA_HOME\/opencode\/(?:opencode\.db(?:-wal|-shm|-journal)?|log\/[^/]+\.log)$/.test(
        name,
      ) || /^TMPDIR\/\.bun-\d+-[a-f0-9]+\.(?:node|so)$/.test(name);
    if (
      !file.isFile() ||
      !runtimeFile ||
      name.includes(token) ||
      (await readFile(path)).includes(token)
    )
      return false;
  }
  return true;
}

async function toolsCheck() {
  const command = process.env.WHALESHARK_ISOLATED_OPENCODE;
  if (!command) {
    const program = installedOpenCode({ HOME: homedir(), PATH: process.env.PATH ?? "" });
    if (!program) {
      console.log("SKIP OpenCode is missing.");
      return 0;
    }
    const child = spawn(
      "unshare",
      [
        "-Urn",
        "sh",
        "-c",
        'ip link set lo up && exec "$@"',
        "check",
        process.execPath,
        fileURLToPath(new URL("./check-opencode.ts", import.meta.url)),
        "--tools",
      ],
      {
        env: { PATH: "/usr/bin:/bin", WHALESHARK_ISOLATED_OPENCODE: program.command },
        stdio: ["ignore", "inherit", "ignore"],
      },
    );
    const [code] = await once(child, "exit").catch((error: unknown) => [
      (error as NodeJS.ErrnoException).code === "ENOENT" ? 127 : 1,
    ]);
    if (code !== 0 && code !== 2)
      console.log(
        "FAIL starting the isolated OpenCode check (requires Linux user and network namespaces and ip).",
      );
    return code === 0 ? 0 : 1;
  }
  return runToolsSteps(
    async (step) => {
      step("checking loopback isolation");
      if (Object.keys(networkInterfaces()).some((name) => name !== "lo")) throw new Error();
      step("creating temporary folders");
      return temporaryFolder();
    },
    (path, step) => isolatedToolsCheck(command, path, step),
    console.log,
  );
}

type ToolsStep = (name: string) => void;

export async function runToolsSteps(
  prepare: (step: ToolsStep) => ReturnType<typeof temporaryFolder>,
  check: (path: string, step: ToolsStep) => Promise<number>,
  log: (message: string) => void,
) {
  let current = "preparing the isolated OpenCode check";
  const step: ToolsStep = (name) => {
    current = name;
  };
  let root: Awaited<ReturnType<typeof temporaryFolder>> | undefined;
  let result = 2;
  const failure = (error: unknown) =>
    log(`FAIL ${current}${error instanceof SyntaxError ? ": invalid JSON" : ""}.`);
  try {
    root = await prepare(step);
    result = await check(root.path, step);
  } catch (error) {
    failure(error);
  } finally {
    step("removing temporary folders");
    try {
      await root?.remove();
    } catch (error) {
      failure(error);
      result = 2;
    }
  }
  return result;
}

async function isolatedToolsCheck(command: string, root: string, step: ToolsStep) {
  const token = randomBytes(32).toString("base64url");
  const clock = systemSessionClock;
  const folder = join(root, "project");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    OPENCODE_DISABLE_MODELS_FETCH: "true",
    OPENCODE_DISABLE_AUTOUPDATE: "true",
  };
  const controller = new AbortController();
  const program = { command, args: [] };
  const start = () =>
    startOpenCode(
      program,
      {
        clean: plainText,
        folder,
        env,
        sessionId: "check",
        processes: { add: () => {}, remove: () => {} },
        log: () => {},
        rawLog: () => {},
        drop: () => {},
        report: () => {},
      },
      clock,
      () => {},
      controller.signal,
      true,
    );
  const received = new Set<string>();
  const endpoint = createServer((req, res) => {
    if (
      req.url !== "/mcp" ||
      req.headers.authorization !== `Bearer ${token}` ||
      req.method !== "POST"
    )
      return res.writeHead(405).end();
    void readBody(req, 65536, 10000, clock)
      .then((read) => {
        if (read.kind !== "read") throw new Error();
        const message: unknown = JSON.parse(read.bytes.toString());
        if (!fields(message) || typeof message.method !== "string") throw new Error();
        received.add(message.method);
        if (message.id === undefined) return res.writeHead(202).end();
        const result =
          message.method === "initialize"
            ? {
                protocolVersion: "2025-03-26",
                capabilities: { tools: { listChanged: true } },
                serverInfo: { name: "dummy", version: "1" },
              }
            : { tools: [] };
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      })
      .catch((error: unknown) => res.destroy(error instanceof Error ? error : undefined));
  });
  try {
    for (const key of [
      "HOME",
      "XDG_CONFIG_HOME",
      "XDG_CACHE_HOME",
      "XDG_DATA_HOME",
      "XDG_STATE_HOME",
      "XDG_RUNTIME_DIR",
      "TMPDIR",
    ]) {
      env[key] = join(root, key);
      await mkdir(env[key], { mode: 0o700 });
    }
    await mkdir(folder);
    step("checking the OpenCode version");
    const adapter = openCodeAdapter({ locate: () => program });
    const check = await adapter.check({ clean: plainText, env, signal: controller.signal });
    if (check.state !== "ready") {
      console.log("SKIP OpenCode version missing, unreadable or unsupported.");
      return 0;
    }
    step("starting the dummy MCP endpoint");
    endpoint.listen(0, "127.0.0.1");
    await once(endpoint, "listening");
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error();
    const isolated = async (phase: "second process" | "restart") => {
      step(`starting OpenCode for ${phase}`);
      const other = await start();
      try {
        step(`checking registration isolation on ${phase}`);
        if (registration(await other.http.mcpList(controller.signal), false) !== "absent")
          throw new Error();
      } finally {
        other.http.close();
        await other.process.close();
      }
    };
    step("starting the private OpenCode server");
    const server = await start();
    try {
      step("checking that idle eviction is disabled");
      const config = await server.http.get("/config");
      if (
        !Array.isArray(config) ||
        !config.some(
          (entry: unknown) =>
            fields(entry) &&
            fields(entry.info) &&
            fields(entry.info.experimental) &&
            entry.info.experimental.location_idle_timeout === false,
        )
      )
        throw new Error();
      const mcp = new OpenCodeMcp(
        { token, url: `http://127.0.0.1:${address.port}/mcp`, servers: [], preAllowed: ["dummy"] },
        { log: () => {}, report: () => {} },
        clock,
      );
      step("registering and confirming the private MCP server");
      await mcp.check(server.http);
      if (!mcp.actions.length) throw new Error();
      step("checking that runtime registration stays out of configuration");
      if (configured(await server.http.get("/config"))) throw new Error();
      step("checking the authenticated initialise handshake");
      if (!received.has("initialize")) throw new Error();
      step("checking the authenticated tool list");
      if (!received.has("tools/list")) throw new Error();
      await isolated("second process");
      step("checking the original registration after starting a second process");
      if (registration(await server.http.mcpList(controller.signal), true) !== "connected")
        throw new Error();
      step("checking for configuration writes and dummy credentials while running");
      if (!(await cleanToolsStorage(root, token))) throw new Error();
      step("closing the private OpenCode server");
    } finally {
      server.http.close();
      await server.process.close();
    }
    await isolated("restart");
    step("checking for configuration writes and dummy credentials after restart");
    if (!(await cleanToolsStorage(root, token))) throw new Error();
    console.log(
      "PASS private registration outside configuration, bearer handshake and list, idle eviction disabled, second process, restart, configuration and dummy storage scan.",
    );
    console.log(
      "SKIP live model and tool use, discovery during a turn, approvals and long idle observation.",
    );
    return 0;
  } finally {
    controller.abort();
    endpoint.close();
    endpoint.closeAllConnections();
  }
}

export async function runOpenCodeCheck(
  selection?: "--approvals" | "--conversation" | "--usage" | "--tools",
): Promise<number> {
  if (selection === "--tools") return toolsCheck();
  const model = checkModel(process.env);
  if (model === false) return 1;
  const manual = selection === "--approvals";
  const usage = selection === "--usage";
  const before = await services("/proc");
  const digest = await configDigest(homedir());
  const root = await temporaryFolder();
  const project = join(root.path, "project");
  const file = join(project, "notes.txt");
  const dataDir = join(root.path, "data");
  let session: string | undefined;
  let history: TimelineItem[] = [];
  let ok = true;
  let listeners = 0,
    starts = 0;
  const pending = new Set(
    manual
      ? approvalNames
      : usage
        ? usageNames
        : selection === "--conversation"
          ? conversationNames
          : basicNames,
  );
  const step: CheckResult = (name, success, detail) => {
    pending.delete(name);
    const label = name + (detail ? " " + detail : "");
    if (success === undefined) console.log("SKIP " + label);
    else result(label, success);
  };
  const result = (name: string, success: boolean) => {
    console.log((success ? "PASS " : "FAIL ") + name);
    if (!success) ok = false;
  };
  console.log("Service before " + (before.join(", ") || "absent"));
  try {
    await mkdir(project);
    await writeFile(file, "one\ntwo\nthree\n");
    for (const round of usage ? [[0]] : [[0, 1, 2, 3], [4]]) {
      let live: unknown;
      const args = serverArgs(["run", "--data-dir", dataDir]);
      if (selection === "--conversation")
        args.unshift("--import", new URL("./opencode-check-observer.ts", import.meta.url).href);
      const child = spawn(process.execPath, args, {
        env: { ...process.env, WHALESHARK_TERMINAL_HOST: "detached" },
        stdio: ["ignore", "ignore", "pipe", selection === "--conversation" ? "ipc" : "ignore"],
      });
      child.on("message", (value: unknown) => {
        live = value;
      });
      const exit = once(child, "exit");
      let connection: ProtocolClient | undefined;
      try {
        const ready = new Promise<void>((resolve) => {
          const lines = new LineSplitter(
            4096,
            (line) => {
              if (line.startsWith("Listening on ")) resolve();
              const version = /^Starting OpenCode (\d+\.\d+\.\d+) /.exec(line);
              if (version) {
                starts++;
                console.log("OpenCode " + version[1]);
              }
              const match =
                /^OpenCode process (\d+) listening on (http:\/\/127\.0\.0\.1:\d+) /.exec(line);
              if (match) {
                listeners++;
                result(
                  "private server " + match[2] + " (PID " + match[1] + ")",
                  !before.includes(match[1]),
                );
              }
            },
            () => {},
          );
          child.stderr?.setEncoding("utf8").on("data", (chunk: string) => lines.push(chunk));
        });
        await withTimeout(ready, 15000, "server startup");
        connection = await connectProtocolClient(socketPathFor(dataDir));
        const { client } = connection;
        await client.call("directory.subscribe", {});
        if (!session && selection !== "--conversation")
          await requireModel(client, "opencode", model);
        if (selection === "--conversation") {
          session = await conversationCheck(connection, project, step, () => live, model, session);
          continue;
        }
        if (manual) {
          await approvals(
            connection,
            project,
            join(root.path, "plugin-loaded"),
            step,
            dataDir,
            model,
          );
          break;
        }
        if (!session) {
          const { project: added } = await client.call("projects.add", { path: project });
          await client.call("projects.setTrust", { project: added.id, trust: "trusted" });
          session = (
            await startCheckSession(client, "opencode", added.id, "full-access", { model })
          ).id;
        }
        const { items } = await client.call("timeline.subscribe", { session });
        if (round[0] === 4)
          step("history after restart", JSON.stringify(history) === JSON.stringify(items));
        for (const index of round) {
          const current = await runTurn(connection, session, index);
          checkTurn(current);
          const label = basicNames[index === 4 ? 5 : index];
          step(label, passed(index, current, await readFile(file, "utf8")));
        }
        if (usage) {
          const until = Date.now() + 1;
          const range = { agent: "opencode", since: until - 86400000, until };
          const models = await client.call("usage.report", { ...range, by: "model" });
          const sessions = await client.call("usage.report", { ...range, by: "session" });
          const id = session;
          const reference = usageReference(dataDir, id);
          step(
            "this session's tokens and reported cost for one model",
            await inspectHistory(project, (http) =>
              usageMatches(http, reference, id, models, sessions),
            ),
          );
        }
        history = (await client.call("timeline.fetch", { session })).items;
      } finally {
        connection?.close();
        child.kill("SIGTERM");
        await withTimeout(exit, 15000, "server shutdown");
      }
    }
    if (usage) await checkLimits(project, step);
  } catch (error) {
    const reason = error instanceof Error ? bounded(error.message) : "OpenCode check";
    const current = pending.values().next().value;
    if (error instanceof TurnFailure && current) step(current, false, reason);
    else result(reason.slice(0, 195), false);
    for (const line of unverified(pending, reason)) console.log(bounded(line));
  } finally {
    try {
      const after = await services("/proc");
      console.log("Service after " + (after.join(", ") || "absent"));
      result("service unchanged", before.join() === after.join());
      const match = privateListeners(starts, listeners);
      if (match === undefined) console.log("UNVERIFIED private listeners");
      else result("private listeners", match);
      result("global configuration unchanged", digest === (await configDigest(homedir())));
      for (const line of observations(await agentLog(dataDir))) console.log(line);
    } finally {
      await root.remove();
    }
  }
  return ok ? 0 : 1;
}
