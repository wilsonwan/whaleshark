import { reportFailure } from "./check-failure.ts";
import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  modelIdSchema,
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

class AssertionFailure extends Error {}

function check(ok: unknown, reason = "dummy value was found or could not be checked"): asserts ok {
  if (!ok) throw new AssertionFailure(reason);
}

export class CodexToolsLog extends ServerLog {
  resumed?: "passed" | "failed";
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
  check(called(items, "ask_for_secret"), "ask_for_secret did not complete");
  check(
    reply && !reply.streaming && reply.text.trim() === String(Array.from(value).length),
    "the reply was not the exact code point count",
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
  const model = process.env.CHECK_MODEL?.trim();
  if (model && !modelIdSchema.safeParse(model).success) {
    out("FAIL model selection, CHECK_MODEL is not a valid model id.");
    out("Unverified tools and resume. No thread could be opened with that model.");
    throw new Error("Invalid model");
  }
  if (model) out(`Model: ${model}`);
  let failed = false;
  async function step<T>(name: string, action: () => Promise<T>) {
    signal.throwIfAborted();
    try {
      const value = await action();
      out(`Pass ${name}.`);
      return { value };
    } catch (error) {
      signal.throwIfAborted();
      failed = true;
      const reason = error instanceof AssertionFailure ? error.message : "the step did not finish";
      out(`FAIL ${name}, ${reason}.`);
      return undefined;
    }
  }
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
  const opened = await step("open session", async () => {
    run.view.applyEntities((await run.client.call("directory.subscribe", {})).entities);
    const { project: added } = await run.client.call("projects.add", { path: project });
    await run.client.call("projects.setTrust", { project: added.id, trust: "trusted" });
    return openSession(
      run.client,
      run.view,
      added.id,
      "full-access",
      timing,
      "codex",
      model ? { model } : {},
    );
  });
  if (!opened) {
    out("Unverified tools and resume. The session did not open.");
    throw new Error("Session failed");
  }
  const session = opened.value;
  const first = turnTools(run.client, run.view, session, timing, out);
  await step("show_message notice", async () => {
    const message = await first.observed(
      "Checking show_message",
      "Call Whaleshark show_message once with text 'tools check'. Reply only with OK.",
    );
    check("items" in message && message.state === "done", "the message turn did not finish");
    check(called(message.items, "show_message"), "show_message did not complete");
    check(
      message.items.some((i) => i.kind === "notice" && i.text === "tools check"),
      "the expected notice was missing",
    );
  });
  const connection = await step("server restart", async () => {
    const next = await run.restart();
    next.view.applyEntities((await next.client.call("directory.subscribe", {})).entities);
    next.view.watch(session);
    next.view.applyItems((await next.client.call("timeline.subscribe", { session })).items);
    return next;
  });
  if (!connection) {
    out("Unverified resume, discovery, secret and hold. The server did not reconnect.");
    throw new Error("Restart failed");
  }
  const { client, view } = connection.value;
  const turns = turnTools(client, view, session, timing, out);
  const discovery = await turns
    .observed(
      "Checking tool discovery",
      "Call Whaleshark session_list with startedByMe true. Reply only with OK.",
    )
    .catch((caught: unknown) => {
      reportFailure("Tool discovery", caught);
      return undefined;
    });
  await step("resume after restart", async () => {
    try {
      checkResume(await run.read(), session);
    } catch {
      log.resumed = "failed";
      throw new AssertionFailure("no matching thread/resume request and reply");
    }
    log.resumed = "passed";
  });
  await step("discovery", async () => {
    check(discovery && "items" in discovery, "the discovery turn did not finish");
    check(called(discovery.items, "session_list"), "session_list did not complete");
  });
  const beforeSecret = view.session?.seq ?? 0;
  const answered = await step("secret request and reply length", async () => {
    const secret = await turns.begin(
      "Checking ask_for_secret",
      "Call Whaleshark ask_for_secret with label check. Reply only with the number of Unicode code points in the result as digits. Never repeat the result or use other tools.",
    );
    const items = () => view.itemsAfter(secret.since);
    const prompt = () => items().find((i) => i.kind === "request" && i.outcome === "open");
    const settled = turns.settledAfter(secret.seq);
    await view
      .waitFor("secret request", timing.turnMs, () => !!prompt() || settled())
      .catch((caught: unknown) => {
        reportFailure("Waiting for a secret request", caught);
      });
    const request = prompt();
    check(
      request?.kind === "request" && request.details.kind === "secret",
      "no secret request was received",
    );
    check(request.details.label === "check", "the secret label was not check");
    out(
      "Enter a disposable dummy value for check, at least 4 characters and at most 8,192 UTF-8 bytes. Never enter a real secret.",
    );
    const value = await (run.ask ?? askDummy)(
      AbortSignal.any([signal, AbortSignal.timeout(timing.turnMs)]),
    );
    check(secretValueSchema.safeParse(value).success, "the dummy value was invalid");
    log.dummy = value;
    await client.call("sessions.answer", {
      session,
      request: request.request,
      answer: { kind: "secret", value },
    });
    await view.waitFor("the length", timing.turnMs, settled).catch(() => {
      throw new AssertionFailure("the secret reply timed out");
    });
    check(view.state === "done", "the secret turn did not finish");
    checkSecretReply(items(), value);
  });
  if (!answered) {
    if (!log.hasDummy) out("Unverified reply length and storage. No dummy value was supplied.");
    if (!turns.settledAfter(beforeSecret)()) await turns.recover(beforeSecret);
  }
  await step("one-minute hold and release", async () => {
    const before = Date.now();
    const held = await turns.begin(
      "Checking keep_working",
      "Call Whaleshark keep_working with minutes 1 and reason check. Reply only with OK.",
    );
    const ended = turns.settledAfter(held.seq);
    await view
      .waitFor("hold", timing.turnMs, () => !!view.session?.data.hold || ended())
      .catch((caught: unknown) => {
        reportFailure("Waiting for a hold", caught);
      });
    const hold = view.session?.data.hold;
    check(
      hold?.reason === "check" && hold.until >= before + 60000 && hold.until <= Date.now() + 60000,
      "the expected one-minute hold was missing",
    );
    await client.call("sessions.send", {
      session,
      text: "Call Whaleshark keep_working with minutes 0 and reason check. Reply only with OK.",
      delivery: "queue",
    });
    await view
      .waitFor("hold release", timing.turnMs, () => !view.session?.data.hold && ended())
      .catch(() => {
        throw new AssertionFailure("the hold was not released in time");
      });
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
      "keep_working did not complete on both turns",
    );
  });
  if (failed) throw new Error("Codex tools check failed");
}
