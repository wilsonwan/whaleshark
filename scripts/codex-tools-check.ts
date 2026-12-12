import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  secretValueSchema,
  type ClientConnection,
  type TimelineItem,
} from "../packages/protocol/src/index.ts";
import { quote } from "../apps/server/src/log.ts";
import { logsFolderName, rawLogFileName } from "../apps/server/src/raw-log.ts";
import {
  defaultTiming,
  isFields,
  openSession,
  ServerLog,
  turnTools,
  type CheckView,
  type Timing,
} from "./claude-code-check.ts";
import type { CodexLogEntry } from "./codex-check.ts";

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Codex tools check failed");
}

export class CodexToolsLog extends ServerLog {
  resumed = false;
  #forms: string[] = [];
  #tail = "";
  #leaked = false;

  get hasDummy() {
    return this.#forms.length > 0;
  }

  set dummy(value: string) {
    this.#forms = [
      ...new Set([value, JSON.stringify(value).slice(1, -1), quote(value, Infinity).slice(1, -1)]),
    ];
  }

  override push(chunk: string) {
    if (this.#forms.length) {
      const current = this.#tail + chunk;
      this.#leaked ||= this.#forms.some((form) => current.includes(form));
      this.#tail = current.slice(1 - Math.max(...this.#forms.map((form) => form.length)));
    }
    super.push(chunk);
  }

  async verify(data: string) {
    check(this.#forms.length && !this.#leaked);
    const logs = join(data, logsFolderName);
    const files = [join(data, "server.db"), join(logs, rawLogFileName)];
    for (const name of await readdir(data))
      if (name.startsWith("server.db-")) files.push(join(data, name));
    for (const name of await readdir(logs))
      if (name.startsWith(rawLogFileName + ".")) files.push(join(logs, name));
    const needles = this.#forms.map((form) => Buffer.from(form).toString("latin1"));
    const longest = Math.max(...needles.map((needle) => needle.length));
    for (const path of files) {
      let tail = "";
      for await (const chunk of createReadStream(path, { encoding: "latin1" })) {
        const text = tail + chunk;
        check(!needles.some((needle) => text.includes(needle)));
        tail = text.slice(1 - longest);
      }
    }
  }
}

export async function askDummy(signal: AbortSignal) {
  const input = createInterface({ input: process.stdin, terminal: true });
  try {
    return await input.question("", { signal });
  } finally {
    input.close();
  }
}

function called(items: TimelineItem[], name: string) {
  return items.some(
    (i) =>
      i.kind === "tool" &&
      i.status === "done" &&
      i.tool.kind === "other" &&
      i.tool.name === "whaleshark." + name,
  );
}

export function checkSecretReply(items: TimelineItem[], value: string) {
  const reply = items.filter((i) => i.kind === "agent").at(-1);
  check(
    called(items, "find_tools") &&
      called(items, "ask_for_secret") &&
      reply &&
      !reply.streaming &&
      reply.text.trim() === String(Array.from(value).length),
  );
}

export function checkResume(entries: CodexLogEntry[], session: string) {
  let thread: string | undefined;
  let start: unknown;
  let resume: unknown;
  for (const entry of entries) {
    if (entry.session !== session) continue;
    const m = entry.message;
    if (entry.fromAdapter) {
      if (m.method === "thread/start" && isFields(m.params) && !m.params.ephemeral) start = m.id;
      if (
        m.method === "thread/resume" &&
        thread &&
        isFields(m.params) &&
        m.params.threadId === thread
      )
        resume = m.id;
    } else if (
      isFields(m.result) &&
      isFields(m.result.thread) &&
      typeof m.result.thread.id === "string"
    ) {
      if (start !== undefined && m.id === start) {
        thread = m.result.thread.id;
        start = undefined;
      } else if (resume !== undefined && m.id === resume && m.result.thread.id === thread) return;
    }
  }
  throw new Error("No matching resume");
}

interface Connection {
  client: ClientConnection;
  view: CheckView;
}
interface Run extends Connection {
  restart: () => Promise<Connection>;
  project: string;
  log: CodexToolsLog;
  out: (line: string) => void;
  signal: AbortSignal;
  timing?: Timing;
  read: () => Promise<CodexLogEntry[]>;
  ask?: (signal: AbortSignal) => Promise<string>;
}

export async function checkTools(run: Run) {
  const { out, project, signal, log } = run;
  const timing = run.timing ?? defaultTiming;
  out(
    "This check spends Codex usage in full access. Codex may keep tool results in its history. Never enter a real secret.",
  );
  out(
    "Unverified title isolation. Codex cannot guarantee a start without configured servers, hooks and built-in tools. Skipping titles.",
  );
  out(
    "Unverified coexistence with your own servers. The check does not inspect their configuration or call them.",
  );
  const agent = (await run.client.call("agents.list", {})).agents.find((a) => a.id === "codex");
  if (agent?.state !== "ready" || !agent.tools || (!run.ask && !process.stdin.isTTY)) {
    out(
      "Unverified tools and resume. A ready Codex with HTTP tools and an interactive terminal are required.",
    );
    throw new Error("Unavailable");
  }
  run.view.applyEntities((await run.client.call("directory.subscribe", {})).entities);
  const { project: added } = await run.client.call("projects.add", { path: project });
  await run.client.call("projects.setTrust", { project: added.id, trust: "trusted" });
  const session = await openSession(run.client, run.view, added.id, "full-access", timing, "codex");
  const first = turnTools(run.client, run.view, session, timing, out);
  const message = await first.observed(
    "Checking show_message",
    "Call Whaleshark show_message once with text 'tools check'. Reply only with OK.",
  );
  check(
    "items" in message &&
      message.state === "done" &&
      called(message.items, "show_message") &&
      message.items.some((i) => i.kind === "notice" && i.text === "tools check"),
  );
  out("Pass show_message notice.");
  const { client, view } = await run.restart();
  view.applyEntities((await client.call("directory.subscribe", {})).entities);
  view.watch(session);
  view.applyItems((await client.call("timeline.subscribe", { session })).items);
  const turns = turnTools(client, view, session, timing, out);
  const secret = await turns.begin(
    "Checking resume and tool discovery",
    "Call Whaleshark find_tools for ask_for_secret, then ask_for_secret with label check. Reply only with the number of Unicode code points in the result as digits. Never repeat the result or use other tools.",
  );
  const items = () => view.itemsAfter(secret.since);
  const prompt = () => items().find((i) => i.kind === "request" && i.outcome === "open");
  const settled = turns.settledAfter(secret.seq);
  await view.waitFor("secret request", timing.turnMs, () => !!prompt() || settled());
  const request = prompt();
  check(
    request?.kind === "request" &&
      request.details.kind === "secret" &&
      request.details.label === "check",
  );
  checkResume(await run.read(), session);
  log.resumed = true;
  out("Pass resume after restart.");
  out(
    "Enter a disposable dummy value for check, at least 4 characters and at most 8,192 UTF-8 bytes. Never enter a real secret.",
  );
  const value = await (run.ask ?? askDummy)(
    AbortSignal.any([signal, AbortSignal.timeout(timing.turnMs)]),
  );
  check(secretValueSchema.safeParse(value).success);
  log.dummy = value;
  await client.call("sessions.answer", {
    session,
    request: request.request,
    answer: { kind: "secret", value },
  });
  await view.waitFor("the length", timing.turnMs, settled);
  check(view.state === "done");
  checkSecretReply(items(), value);
  out("Pass discovery, secret request and reply length.");
  const before = Date.now();
  const held = await turns.begin(
    "Checking keep_working",
    "Call Whaleshark keep_working with minutes 1 and reason check. Reply only with OK.",
  );
  const ended = turns.settledAfter(held.seq);
  await view.waitFor("hold", timing.turnMs, () => !!view.session?.data.hold || ended());
  const hold = view.session?.data.hold;
  check(
    hold?.reason === "check" && hold.until >= before + 60000 && hold.until <= Date.now() + 60000,
  );
  await client.call("sessions.send", {
    session,
    text: "Call Whaleshark keep_working with minutes 0 and reason check. Reply only with OK.",
    delivery: "queue",
  });
  await view.waitFor("hold release", timing.turnMs, () => !view.session?.data.hold && ended());
  const both = view.itemsAfter(held.since);
  const clear = both.filter((i) => i.kind === "user").at(1);
  check(
    clear &&
      view.state === "done" &&
      called(
        both.filter((i) => i.seq < clear.seq),
        "keep_working",
      ) &&
      called(view.itemsAfter(clear.seq), "keep_working"),
  );
  out("Pass one-minute hold and release.");
}
