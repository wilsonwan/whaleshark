import { randomBytes } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { UserMessages } from "../apps/server/src/claude-code-input.ts";
import { installedClaudeCode } from "../apps/server/src/claude-code.ts";
import { logsFolderName, rawLogFileName } from "../apps/server/src/raw-log.ts";
import { socketPathFor } from "../apps/server/src/paths.ts";
import type { ClientConnection, TimelineItem } from "../packages/protocol/src/index.ts";
import {
  CheckView,
  checkModel,
  requireModel,
  claudeCodeAgent,
  connectToServer,
  startServer,
  stopServer,
  stopSignals,
  waitUntilListening,
  defaultTiming,
  isFields,
  openSession,
  readRawLog,
  ServerLog,
  turnTools,
  type LoggedMessage,
  type Timing,
} from "./claude-code-check.ts";

export const toolPrompts = {
  message:
    "Use the Whaleshark show_message tool once to show the words 'tools check'. Reply only with OK.",
  secret:
    "Use Whaleshark find_tools to find the tool that asks me for a secret. Use that tool now to ask for a secret labelled 'check', then tell me only how many characters it has. Do not repeat the secret or use any other tool.",
  hold: "Use Whaleshark keep_working for 1 minute with the reason 'check'. Reply only with OK.",
  release:
    "End the hold by calling Whaleshark keep_working with 0 minutes and reason 'check'. Reply only with OK.",
};

function check(condition: unknown, problem: string): asserts condition {
  if (!condition) throw new Error(problem);
}

export function connected(messages: readonly LoggedMessage[], session: string): boolean {
  const init = messages.find(
    (entry) =>
      entry.session === session &&
      entry.message.type === "system" &&
      entry.message.subtype === "init",
  )?.message;
  return (
    Array.isArray(init?.mcp_servers) &&
    init.mcp_servers.some(
      (server) =>
        isFields(server) &&
        server.name === "whaleshark" &&
        server.source === "dynamic" &&
        server.status === "connected",
    )
  );
}

export class ToolsLog extends ServerLog {
  readonly value = randomBytes(6).toString("hex");
  leaked = false;
  #suffix = "";
  readonly processes = new Map<string, number>();

  override push(chunk: string): void {
    const text = this.#suffix + chunk;
    if (text.includes(this.value)) this.leaked = true;
    this.#suffix = text.slice(1 - this.value.length);
    super.push(chunk);
    for (const line of this.tail()) {
      const start = /^Started the agent process (\d+) for session (\S+)$/u.exec(line);
      if (start) this.processes.set(start[2], Number(start[1]));
    }
  }
}

export async function checkArguments(pid: number, proc = "/proc"): Promise<number> {
  const pids = new Set([pid]);
  for (const current of pids) {
    const folder = join(proc, String(current));
    const args = await readFile(join(folder, "cmdline"), "utf8");
    check(
      args.length > 0 && !args.includes("--mcp-config") && !/[A-Za-z0-9_-]{43}/u.test(args),
      "an unreadable command line, MCP flag or possible token",
    );
    for (const thread of await readdir(join(folder, "task"))) {
      const children = await readFile(join(folder, "task", thread, "children"), "utf8");
      for (const child of children.match(/\d+/gu) ?? []) pids.add(Number(child));
    }
  }
  return pids.size;
}

export async function checkStorage(data: string, log: ToolsLog): Promise<void> {
  const files = ["server.db", join(logsFolderName, rawLogFileName)];
  for (const name of await readdir(data)) if (name.startsWith("server.db-")) files.push(name);
  for (const name of await readdir(join(data, logsFolderName)))
    if (name.startsWith(rawLogFileName + ".")) files.push(join(logsFolderName, name));
  for (const name of files) {
    let suffix = "";
    for await (const chunk of createReadStream(join(data, name), { encoding: "latin1" })) {
      const text = suffix + chunk;
      check(!text.includes(log.value), "the generated secret was found in storage");
      suffix = text.slice(1 - log.value.length);
    }
  }
  check(!log.leaked, "the generated secret was found in the server log");
}

export function settingsStamp(env: NodeJS.ProcessEnv): string {
  const config = env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? homedir(), ".claude");
  return ["settings.json", "settings.local.json"]
    .map((name) => {
      const file = statSync(join(config, name), { throwIfNoEntry: false, bigint: true });
      return file ? `${file.ino}/${file.ctimeNs}/${file.size}` : "missing";
    })
    .join(",");
}

export async function collision(
  root: string,
  project: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const program = installedClaudeCode({ HOME: env.HOME ?? homedir(), PATH: env.PATH ?? "" });
  check(program, "Claude Code is not installed");
  const home = join(root, "collision");
  await mkdir(home);
  const fixture = { type: "http", url: "http://127.0.0.1:1/unused" };
  await writeFile(
    join(home, ".claude.json"),
    JSON.stringify({
      mcpServers: {
        whaleshark: fixture,
        control: { ...fixture, url: "http://127.0.0.1:1/control" },
      },
    }),
  );
  const requireServer: (
    name: "@anthropic-ai/claude-agent-sdk",
  ) => typeof import("../apps/server/node_modules/@anthropic-ai/claude-agent-sdk/sdk.js") =
    createRequire(new URL("../apps/server/package.json", import.meta.url));
  const { query } = requireServer("@anthropic-ai/claude-agent-sdk");
  const input = new UserMessages();
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), 30_000);
  const probe = query({
    prompt: input,
    options: {
      model: env.CHECK_MODEL,
      pathToClaudeCodeExecutable: program.command,
      cwd: project,
      env: {
        HOME: home,
        PATH: env.PATH,
        TMPDIR: root,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      },
      settingSources: ["user"],
      persistSession: false,
      abortController,
      mcpServersDelivery: "initialize",
      mcpServers: {
        whaleshark: { type: "http", url: "http://127.0.0.1:1/dynamic", alwaysLoad: true },
      },
    },
  });
  try {
    await probe.initializationResult();
    const servers = await probe.mcpServerStatus();
    check(
      servers.some((server) => server.name === "control" && server.source === "user"),
      "the temporary user configuration did not load",
    );
    check(
      servers.find((server) => server.name === "whaleshark")?.source === "dynamic",
      "the dynamic server did not win the name collision",
    );
  } finally {
    clearTimeout(timer);
    input.end();
    probe.close();
  }
}

function called(items: TimelineItem[], name: string) {
  return items.some(
    (item) =>
      item.kind === "tool" &&
      item.status === "done" &&
      item.tool.kind === "other" &&
      item.tool.name === `mcp__whaleshark__${name}`,
  );
}

export async function toolTurns(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  projectPath: string,
  value: string,
  inspect: (session: string) => Promise<void>,
  out: (line: string) => void,
  timing: Timing = defaultTiming,
): Promise<void> {
  view.applyEntities((await client.call("directory.subscribe", {})).entities);
  const { project } = await client.call("projects.add", { path: projectPath });
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const session = await openSession(client, view, project.id, "full-access", timing);
  const { begin, settledAfter, observed } = turnTools(client, view, session, timing, (name) =>
    out(`Running ${name}`),
  );
  const message = await observed("show_message", toolPrompts.message);
  check(
    "items" in message &&
      message.state === "done" &&
      message.items.some((item) => item.kind === "notice" && item.text === "tools check"),
    "no tools check notice",
  );
  await inspect(session);
  out("pass  show_message added tools check and init listed whaleshark as connected (dynamic)");

  const secret = await begin("find_tools and ask_for_secret", toolPrompts.secret);
  const items = () => view.itemsAfter(secret.since);
  const request = () => items().find((item) => item.kind === "request" && item.outcome === "open");
  const settled = settledAfter(secret.seq);
  await view.waitFor(
    "the secret request",
    timing.turnMs,
    () => settled() || request() !== undefined,
  );
  const open = request();
  check(
    open?.kind === "request" && open.details.kind === "secret" && open.details.label === "check",
    "no secret request labelled check",
  );
  await client.call("sessions.answer", {
    session,
    request: open.request,
    answer: { kind: "secret", value },
  });
  await view.waitFor("the secret reply", timing.turnMs, settled);
  check(
    view.state === "done" && called(items(), "find_tools") && called(items(), "ask_for_secret"),
    "the two tools did not complete in one turn",
  );
  check(
    items().some(
      (item) => item.kind === "agent" && new RegExp(`\\b${value.length}\\b`, "u").test(item.text),
    ),
    "the reply did not give the length",
  );
  out(`pass  find_tools loaded ask_for_secret and the reply gave the length (${value.length})`);

  const before = Date.now();
  const held = await begin("keep_working", toolPrompts.hold);
  await view.waitFor(
    "a hold",
    timing.turnMs,
    () => !!view.session?.data.hold || settledAfter(held.seq)(),
  );
  const hold = view.session?.data.hold;
  check(
    hold?.reason === "check" && hold.until >= before + 60_000 && hold.until <= Date.now() + 60_000,
    "no one-minute hold for check",
  );
  await client.call("sessions.send", { session, text: toolPrompts.release, delivery: "queue" });
  await view.waitFor(
    "the hold to end",
    timing.turnMs,
    () => !view.session?.data.hold && settledAfter(held.seq)(),
  );
  const release = view
    .itemsAfter(held.since)
    .filter((item) => item.kind === "user")
    .at(1);
  check(
    release && view.state === "done" && called(view.itemsAfter(release.seq), "keep_working"),
    "the second prompt did not release the hold",
  );
  out("pass  keep_working held the session for check and released it on the next turn");
}

export async function runToolsCheck(): Promise<number> {
  const model = checkModel(process.env);
  if (model === false) return 1;
  const root = await mkdtemp(join(tmpdir(), "ws-cc-tools-"));
  const data = join(root, "data");
  const project = join(root, "project");
  const view = new CheckView(model);
  const log = new ToolsLog();
  const env = process.env;
  const before = settingsStamp(env);
  const interrupt = () => view.abort("interrupted");
  for (const signal of stopSignals) process.on(signal, interrupt);
  let passed = false;
  try {
    await mkdir(data);
    await mkdir(project);
    const server = startServer(data, env, log);
    try {
      check(await waitUntilListening(server, log, () => view.aborted), "the server did not start");
      const connection = await connectToServer(socketPathFor(data), view);
      try {
        await requireModel(connection.client, claudeCodeAgent, model);
        await toolTurns(
          connection.client,
          view,
          project,
          log.value,
          async (session) => {
            const pid = log.processes.get(session);
            check(pid, "no session process");
            const count = await checkArguments(pid);
            console.log(
              `pass  checked ${count} process command line(s) for --mcp-config and token-shaped strings`,
            );
            const raw = await readFile(join(data, logsFolderName, rawLogFileName), "utf8");
            check(connected(readRawLog([raw]).messages, session), "no connected dynamic server");
          },
          console.log,
        );
        await checkStorage(data, log);
      } finally {
        connection.close();
      }
    } finally {
      const stopped = await stopServer(server, "stop the server");
      check(stopped.passed, "the server did not stop cleanly");
    }
    await checkStorage(data, log);
    console.log("pass  no generated secret in the database, raw log or server log");
    console.log(`Claude Code ${log.claudeCodeVersion ?? "unknown"}`);
    console.log("Running the name collision check in a temporary home without a prompt");
    await collision(root, project, env);
    console.log("pass  user configuration loaded and the dynamic whaleshark server won");
    passed = true;
  } catch (error) {
    console.log(
      "FAIL",
      error instanceof Error
        ? error.message
            .replaceAll(log.value, "[secret]")
            .replace(/\p{Cc}/gu, " ")
            .slice(0, 200)
        : "the check failed",
    );
  } finally {
    for (const signal of stopSignals) process.off(signal, interrupt);
    await rm(root, { recursive: true, force: true });
  }
  console.log(
    "Compared metadata only for settings.json and settings.local.json. File contents were not compared.",
  );
  const unchanged = settingsStamp(env) === before;
  console.log(
    unchanged
      ? "pass  Claude Code user settings metadata unchanged"
      : "FAIL  Claude Code user settings metadata changed",
  );
  return passed && unchanged && !view.aborted ? 0 : 1;
}
