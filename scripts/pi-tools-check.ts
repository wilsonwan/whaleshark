import { DatabaseSync } from "node:sqlite";
import { constants } from "node:fs";
import fs, { mkdir, opendir } from "node:fs/promises";
import { hash } from "node:crypto";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { ClientConnection, TimelineItem } from "../packages/protocol/src/index.ts";
import { agentRecordsFolder } from "../apps/server/src/agent-records.ts";
import { parseProcessStat } from "../apps/server/src/process-stat.ts";
import {
  compareVersions,
  minimumVersions,
  parseVersion,
} from "../apps/server/src/agent-versions.ts";
import {
  CheckView,
  defaultTiming,
  isFields,
  openSession,
  ServerLog,
  turnTools,
} from "./claude-code-check.ts";

class CheckSkipped extends Error {}
export class ReportedPiFailure extends Error {}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

export function piCheckFailure(error: unknown, log: PiCheckLog) {
  let text = error instanceof Error ? error.message : String(error);
  let clean = "";
  for (let index = log.match(text); index >= 0; index = log.match(text)) {
    clean += text.slice(0, index) + "[hidden]";
    text = text.slice(index + 43);
  }
  clean += text;
  if (log.dummy) clean = clean.replaceAll(log.dummy, "[hidden]");
  return clean.replace(/\p{Cc}/gu, " ").slice(0, 200);
}

async function read(path: string, limit = 1024 * 1024) {
  const file = await fs.open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.size <= limit, "Unexpected file type or size.");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of file.createReadStream({ autoClose: false, end: limit })) {
      size += (chunk as Buffer).length;
      check(size <= limit, "File exceeded the check limit.");
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  } finally {
    await file.close();
  }
}

async function config(path: string) {
  try {
    const bytes = await read(path);
    const data: unknown = JSON.parse(bytes.toString());
    check(isFields(data), "Invalid Pi configuration.");
    return { bytes, data };
  } catch (error) {
    if (isFields(error) && error.code === "ENOENT")
      return { bytes: Buffer.alloc(0), data: {} as Record<string, unknown> };
    throw error;
  }
}

export class PiCheckLog extends ServerLog {
  #tail = "";
  #issued = new Set<string>();
  readonly observer = {
    module: new URL("./pi-check-observer.ts", import.meta.url),
    receive: (value: unknown) => {
      if (typeof value === "string" && /^[a-f0-9]{64}$/.test(value)) this.#issued.add(value);
    },
  };
  dummy = "";
  leaked = false;

  match(text: string) {
    for (const run of text.matchAll(/[\w-]{43,}/g)) {
      for (let i = 0; i <= run[0].length - 43; i++) {
        if (this.#issued.has(hash("sha256", run[0].slice(i, i + 43)))) return run.index + i;
      }
    }
    return -1;
  }

  #jsonField(text: string, root: string): string | undefined {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (caught) {
      if (!(caught instanceof SyntaxError)) throw caught;
      return;
    }
    const pending = [{ value, field: root }];
    for (let item = pending.pop(); item; item = pending.pop()) {
      const { value, field } = item;
      if (typeof value === "string" && this.match(value) >= 0) return field || "contents";
      if (!value || typeof value !== "object") continue;
      for (const [key, child] of Object.entries(value)) {
        const next = Array.isArray(value)
          ? field + "[" + key + "]"
          : field
            ? field + "." + key
            : key;
        pending.push({ value: child, field: next });
      }
    }
  }

  inspect(path: string, text: string, column = "") {
    const match = this.match(text);
    if (match < 0 && !text.includes("\\u")) return;
    let field = this.#jsonField(text, column);
    if (!field && text.includes("\n")) {
      for (const line of text.split("\n")) {
        const json = line.replace(/^\S+ \S+ (?=\{)/u, "");
        field = this.#jsonField(json, column);
        if (field) break;
      }
    }
    if (!field && match < 0) return;
    field ||= column || "contents";
    const name = basename(path);
    const safe = (label: string) =>
      this.match(label) < 0 && !label.includes(this.dummy || "\0")
        ? label.slice(0, 100).replace(/\p{Cc}/gu, " ")
        : "[hidden]";
    throw new Error("Issued tool token in " + safe(name) + ", field " + safe(field) + ".");
  }

  get count() {
    return this.#issued.size;
  }

  override push(chunk: string) {
    const text = this.#tail + chunk;
    if (this.match(text) >= 0 || (this.dummy && text.includes(this.dummy))) this.leaked = true;
    this.#tail = text.slice(-128);
    super.push(chunk);
  }
}

function inspectDatabase(path: string, log: PiCheckLog) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    for (const { name, type } of db.prepare("PRAGMA main.table_list").iterate()) {
      if (type !== "table" || typeof name !== "string") continue;
      const rows = db.prepare('SELECT * FROM main."' + name.replaceAll('"', '""') + '"');
      rows.setReadBigInts(true);
      for (const row of rows.iterate()) {
        for (const [key, value] of Object.entries(row)) {
          if (typeof value === "string") log.inspect(path, value, name + "." + key);
        }
      }
    }
  } finally {
    db.close();
  }
}

async function files(root: string) {
  const paths: string[] = [];
  let count = 0;
  for await (const entry of await opendir(root, { recursive: true })) {
    check(++count <= 512, "Too many check files.");
    if (entry.isFile()) paths.push(join(entry.parentPath, entry.name));
  }
  return paths;
}

async function readIfPresent(path: string, limit: number) {
  try {
    return (await read(path, limit)).toString();
  } catch (error) {
    if (isFields(error) && (error.code === "ENOENT" || error.code === "ESRCH")) return;
    throw error;
  }
}

async function alive(proc: string, pid: number, start: string) {
  const stat = await readIfPresent(join(proc, "stat"), 65536);
  if (stat === undefined) return false;
  const current = parseProcessStat(stat);
  check(current, "Invalid session process status.");
  const state = stat.slice(stat.lastIndexOf(")") + 1).trimStart()[0];
  if (current.start !== start || state === "Z") return false;
  check(current.group === pid, "The session process changed.");
  return true;
}

export async function checkPiProcesses(
  data: string,
  log: PiCheckLog,
  procRoot = "/proc",
  expected = 2,
) {
  check(log.count >= expected, "Missing issued token hashes for the sessions.");
  const unreadable = "Unreadable process or issued token in arguments or environment.";
  let count = 0;
  for (const path of await files(join(data, agentRecordsFolder))) {
    const text = await readIfPresent(path, 4096);
    if (text === undefined) continue;
    const record: unknown = JSON.parse(text);
    check(
      isFields(record) &&
        typeof record.pid === "number" &&
        Number.isSafeInteger(record.pid) &&
        record.pid > 1 &&
        basename(path) === String(record.pid) &&
        record.group === record.pid &&
        typeof record.start === "string" &&
        /^\d+$/.test(record.start),
      "Invalid session process record.",
    );
    const { pid, start } = record;
    const proc = join(procRoot, String(pid));
    if (!(await alive(proc, pid, start))) continue;
    let args: string;
    let environment: string;
    try {
      args = (await read(join(proc, "cmdline"), 4 * 1024 * 1024)).toString("latin1");
      environment = (await read(join(proc, "environ"), 4 * 1024 * 1024)).toString("latin1");
    } catch {
      if (!(await alive(proc, pid, start))) continue;
      throw new Error(unreadable);
    }
    if (!(await alive(proc, pid, start))) continue;
    check(args && environment && log.match(args) < 0 && log.match(environment) < 0, unreadable);
    if (!args.includes("\0--no-session\0")) count++;
  }
  if (count < expected)
    return `Session processes unverified: ${count} of ${expected} inspected, the others had ended`;
}

export async function dummyValue(signal: AbortSignal) {
  const input = createInterface({ input: process.stdin, terminal: true });
  try {
    console.log(
      "Enter a unique dummy value for check (12 to 64 letters or digits). Pi may save it. Never enter a real secret.",
    );
    return await input.question("", { signal });
  } finally {
    input.close();
  }
}

function called(items: TimelineItem[], name: string) {
  return items.some(
    (item) =>
      item.kind === "tool" &&
      item.status === "done" &&
      item.tool.kind === "other" &&
      item.tool.name === "mcp__whaleshark__" + name,
  );
}

export async function exercisePiTools(
  { client, view }: { client: ClientConnection; view: CheckView },
  {
    root,
    data,
    folder,
    store,
    log,
    out,
    ask,
  }: {
    root: string;
    data: string;
    folder: string;
    store: string;
    log: PiCheckLog;
    out: (message: string) => void;
    ask: (signal: AbortSignal) => Promise<string>;
  },
) {
  const settings = join(folder, "settings.json");
  const mcp = join(folder, "mcp.json");
  const path = join(root, "tools");
  await mkdir(path);
  const prompts = [
    "Pi setup",
    "show_message",
    "configured tools",
    "find_tools and ask_for_secret",
    "title reply",
    "title",
  ];
  let failure = "";
  let sessions = 0;
  let baseline: { settings: Buffer; mcp: Buffer } | undefined;
  try {
    const before = await config(settings);
    const servers = await config(mcp);
    baseline = { settings: before.bytes, mcp: servers.bytes };
    const configured = servers.data.mcpServers;
    if (isFields(configured) && Object.hasOwn(configured, "whaleshark"))
      throw new CheckSkipped(
        "A configured whaleshark server takes precedence. Skipped the tools check.",
      );
    if (Array.isArray(before.data.extensions) && before.data.extensions.includes("-builtin:mcp"))
      throw new CheckSkipped("Built-in MCP is disabled. Skipped the tools check.");
    const own = isFields(configured)
      ? Object.entries(configured).filter(
          ([, value]) => isFields(value) && value.enabled !== false && value.exposure === "direct",
        )
      : [];
    const pi = (await client.call("agents.list", {})).agents.find((agent) => agent.id === "pi");
    const version = pi?.version && parseVersion(pi.version);
    if (pi?.state !== "ready" || !version || compareVersions(version, minimumVersions.pi) < 0)
      throw new CheckSkipped(
        `Skipped the tools check. Pi is ${pi?.state ?? "missing"} or unsupported.`,
      );
    prompts.shift();
    const { project } = await client.call("projects.add", { path });
    await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
    const start = () => openSession(client, view, project.id, "full-access", defaultTiming, "pi");
    const session = await start();
    sessions++;
    const tools = turnTools(client, view, session, defaultTiming, undefined);
    const shown = await tools.observed(
      "message",
      "Show the text tools check using Whaleshark show_message. Then list the names of other visible MCP tools without calling them.",
    );
    if ("failure" in shown) throw new Error(shown.failure.reason);
    check(
      shown.state === "done" &&
        called(shown.items, "show_message") &&
        shown.items.some((item) => item.kind === "notice" && item.text === "tools check"),
      "No tools check notice. Check for a collision, disabled or replaced MCP, or a connection failure.",
    );
    out("Passed mcp__whaleshark__show_message");
    prompts.shift();
    for (const [name] of own)
      check(
        shown.items.some(
          (item) => item.kind === "agent" && item.text.includes("mcp__" + name + "__"),
        ),
        "A configured direct MCP server was not visible.",
      );
    out(
      own.length
        ? "Pi reported tools from the configured direct servers."
        : "No configured direct servers to check. Verify deferred or hidden servers in Pi.",
    );
    prompts.shift();
    const { since, seq } = await tools.begin(
      "secret",
      "Find ask_for_secret through Whaleshark find_tools. Call it with label check for a dummy value. Reply with only its length as digits. Never repeat the value.",
    );
    const items = () => view.itemsAfter(since);
    const request = () => items().find((i) => i.kind === "request" && i.outcome === "open");
    const settled = tools.settledAfter(seq);
    await view.waitFor("check", defaultTiming.turnMs, () => !!request() || settled());
    const pending = request();
    check(
      pending?.kind === "request" &&
        pending.details.kind === "secret" &&
        pending.details.label === "check",
      "Expected a secret request labelled check.",
    );
    const value = await ask(AbortSignal.timeout(defaultTiming.turnMs));
    check(/^[A-Za-z0-9]{12,64}$/u.test(value), "Invalid dummy value.");
    log.dummy = value;
    await client.call("sessions.answer", {
      session,
      request: pending.request,
      answer: { kind: "secret", value },
    });
    await view.waitFor("length", defaultTiming.turnMs, settled);
    check(
      view.state === "done" &&
        called(items(), "find_tools") &&
        called(items(), "ask_for_secret") &&
        items()
          .filter((i) => i.kind === "agent")
          .at(-1)
          ?.text.trim() === String(value.length),
      "Expected both tools and just the length.",
    );
    out("Passed mcp__whaleshark__find_tools and mcp__whaleshark__ask_for_secret");
    prompts.shift();
    const next = await start();
    sessions++;
    const reply = "Reply with the single word ok";
    const deadline = Date.now() + 120000;
    const result = await turnTools(client, view, next, defaultTiming, undefined).observed(
      "title",
      reply,
    );
    if ("failure" in result) throw new Error(result.failure.reason);
    check(
      result.state === "done" &&
        result.items.some((i) => i.kind === "agent" && i.text.trim().toLowerCase() === "ok"),
      "Expected ok.",
    );
    out("Passed title reply");
    prompts.shift();
    const remaining = Math.max(0, deadline - Date.now());
    let arrived = true;
    try {
      await view.waitFor("title", remaining, () => {
        const title = view.session?.data.title;
        return (
          !!title &&
          title !== reply &&
          title.trim().split(/\s+/u).length >= 2 &&
          Array.from(title).length <= 100
        );
      });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== `timed out after ${remaining / 1000} seconds waiting for title`
      )
        throw error;
      arrived = false;
    }
    out(
      arrived && Date.now() <= deadline
        ? "Passed title"
        : "Title unverified: no title within the wait",
    );
  } catch (error) {
    if (error instanceof CheckSkipped) throw error;
    failure = (prompts.shift() + ": " + piCheckFailure(error, log)).slice(0, 195);
    out("FAIL " + failure);
    for (const pending of prompts) out((pending + " unverified: " + failure).slice(0, 200));
  }
  async function compare(name: string, run: () => Promise<void | string> | void) {
    try {
      const unverified = await run();
      out(unverified ?? "Passed " + name);
    } catch (error) {
      const reason = (name + ": " + piCheckFailure(error, log)).slice(0, 195);
      failure ||= reason;
      out("FAIL " + reason);
    }
  }
  if (sessions)
    await compare("session processes", () => checkPiProcesses(data, log, "/proc", sessions));
  else out(("Session processes unverified: " + failure).slice(0, 200));
  const earlierFailure = failure;
  return async () => {
    failure = earlierFailure;
    await compare("storage", async () => {
      const history = sessions ? await files(store) : [];
      if (sessions)
        await compare("session count", () =>
          check(
            history.length === sessions,
            "Expected one Pi file per conversation and none for titles.",
          ),
        );
      else out(("Session count unverified: " + failure).slice(0, 200));
      for (const file of [...history, ...(await files(data)), ...(await files(path))]) {
        const bytes = await read(file, 32 * 1024 * 1024);
        if (bytes.subarray(0, 16).toString() === "SQLite format 3\0") inspectDatabase(file, log);
        log.inspect(file, bytes.toString("utf8"));
        check(
          history.includes(file) || !log.dummy || !bytes.includes(log.dummy),
          "Dummy value in Whaleshark storage.",
        );
      }
    });
    await compare("logs", () =>
      check(!log.leaked, "Issued tool token or dummy value in server output."),
    );
    const original = baseline;
    if (!original) out(("Configuration unverified: " + failure).slice(0, 200));
    else
      await compare("configuration", async () => {
        check(
          original.settings.equals((await config(settings)).bytes) &&
            original.mcp.equals((await config(mcp)).bytes),
          "Pi settings or MCP configuration changed.",
        );
      });
    if (failure) throw new ReportedPiFailure(failure);
  };
}
