import { DatabaseSync } from "node:sqlite";
import { constants } from "node:fs";
import { mkdir, open, opendir } from "node:fs/promises";
import { hash } from "node:crypto";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { ClientConnection, TimelineItem } from "../packages/protocol/src/index.ts";
import { agentRecordsFolder, parseProcessStat } from "../apps/server/src/agent-records.ts";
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

class CheckFailure extends Error {}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new CheckFailure(message);
}

export function piCheckFailure(error: unknown) {
  return error instanceof CheckFailure ? error.message : "The Pi tools check could not finish.";
}

async function read(path: string, limit = 1024 * 1024) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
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
    } catch {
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
    throw new CheckFailure("Issued tool token in " + safe(name) + ", field " + safe(field) + ".");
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

export async function checkPiProcesses(data: string, log: PiCheckLog, procRoot = "/proc") {
  check(log.count >= 2, "Missing issued token hashes for the two sessions.");
  let count = 0;
  for (const path of await files(join(data, agentRecordsFolder))) {
    const record: unknown = JSON.parse((await read(path, 4096)).toString());
    check(
      isFields(record) && typeof record.pid === "number" && Number.isSafeInteger(record.pid),
      "Invalid session process record.",
    );
    const proc = join(procRoot, String(record.pid));
    const current = parseProcessStat((await read(join(proc, "stat"), 65536)).toString());
    check(
      current && current.start === record.start && current.group === record.pid,
      "The session process changed.",
    );
    for (const part of ["cmdline", "environ"]) {
      const text = (await read(join(proc, part), 4 * 1024 * 1024)).toString("latin1");
      check(
        text && log.match(text) < 0,
        "Unreadable process or issued token in arguments or environment.",
      );
    }
    count++;
  }
  check(count >= 2, "Could not inspect both session processes.");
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
  const pi = (await client.call("agents.list", {})).agents.find((agent) => agent.id === "pi");
  const version = pi?.version && parseVersion(pi.version);
  check(
    pi?.state === "ready" && version && compareVersions(version, minimumVersions.pi) >= 0,
    `Skipped the tools check. Pi is ${pi?.state ?? "missing"} or unsupported.`,
  );
  const settings = join(folder, "settings.json");
  const mcp = join(folder, "mcp.json");
  const before = await config(settings);
  const servers = await config(mcp);
  const configured = servers.data.mcpServers;
  check(
    !isFields(configured) || !Object.hasOwn(configured, "whaleshark"),
    "A configured whaleshark server takes precedence. Skipped the tools check.",
  );
  check(
    !Array.isArray(before.data.extensions) || !before.data.extensions.includes("-builtin:mcp"),
    "Built-in MCP is disabled. Skipped the tools check.",
  );
  const own = isFields(configured)
    ? Object.entries(configured).filter(
        ([, value]) => isFields(value) && value.enabled !== false && value.exposure === "direct",
      )
    : [];
  const path = join(root, "tools");
  await mkdir(path);
  const { project } = await client.call("projects.add", { path });
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const start = () => openSession(client, view, project.id, "full-access", defaultTiming, "pi");
  const session = await start();
  const tools = turnTools(client, view, session, defaultTiming, undefined);
  const shown = await tools.observed(
    "message",
    "Show the text tools check using Whaleshark show_message. Then list the names of other visible MCP tools without calling them.",
  );
  check(
    "items" in shown &&
      shown.state === "done" &&
      called(shown.items, "show_message") &&
      shown.items.some((item) => item.kind === "notice" && item.text === "tools check"),
    "No tools check notice. Check for a collision, disabled or replaced MCP, or a connection failure.",
  );
  out("Passed mcp__whaleshark__show_message");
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
  const next = await start();
  const reply = "Reply with the single word ok";
  const deadline = Date.now() + 120000;
  const result = await turnTools(client, view, next, defaultTiming, undefined).observed(
    "title",
    reply,
  );
  check(
    "items" in result &&
      result.state === "done" &&
      result.items.some((i) => i.kind === "agent" && i.text.trim().toLowerCase() === "ok"),
    "Expected ok.",
  );
  await view.waitFor("title", Math.max(0, deadline - Date.now()), () => {
    const title = view.session?.data.title;
    return (
      !!title &&
      title !== reply &&
      title.trim().split(/\s+/u).length >= 2 &&
      Array.from(title).length <= 100
    );
  });
  check(Date.now() <= deadline, "The title arrived late.");
  await checkPiProcesses(data, log);
  out("Passed title and session process checks");
  return async () => {
    const history = await files(store);
    check(history.length === 2, "Expected one Pi file per conversation and none for titles.");
    for (const file of [...history, ...(await files(data)), ...(await files(path))]) {
      const bytes = await read(file, 32 * 1024 * 1024);
      if (bytes.subarray(0, 16).toString() === "SQLite format 3\0") inspectDatabase(file, log);
      log.inspect(file, bytes.toString("utf8"));
      check(history.includes(file) || !bytes.includes(value), "Dummy value in Whaleshark storage.");
    }
    check(!log.leaked, "Issued tool token or dummy value in server output.");
    check(
      before.bytes.equals((await config(settings)).bytes) &&
        servers.bytes.equals((await config(mcp)).bytes),
      "Pi settings or MCP configuration changed.",
    );
    out("Passed session count, storage, logs and configuration checks");
  };
}
