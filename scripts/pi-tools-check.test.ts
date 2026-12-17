import { TokenStore } from "../apps/server/src/tools/tokens.ts";
import { hash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile, writeFile, unlink, readdir } from "node:fs/promises";
import { expect, test } from "vite-plus/test";
import {
  start,
  stop,
  socketPath,
  root,
  home,
  dataDir,
  useSessionServers,
} from "../apps/server/src/test-session-server.ts";
import type { ClientConnection } from "../packages/protocol/src/index.ts";
import { connectToServer, CheckView } from "./claude-code-check.ts";
import { exercisePiTools, PiCheckLog, checkPiProcesses } from "./pi-tools-check.ts";

useSessionServers();

function issuedLog() {
  const log = new PiCheckLog();
  const tokens = new TokenStore();
  const issued = tokens.issue("one", 0);
  log.observer.receive(issued.grant.hash.toString("hex"));
  log.observer.receive(tokens.issue("two", 0).grant.hash.toString("hex"));
  return { log, issued };
}

test("the person's tools check passes a working Pi with a chosen model and finds every leak", async () => {
  const store = join(root, "sessions");
  const server = await start("pi", { PI_CODING_AGENT_SESSION_DIR: store });
  const view = new CheckView("other/reason/v2");
  const connection = await connectToServer(socketPath, view, "pi-tools");
  const { client } = connection;
  const lines: string[] = [];
  const { log, issued } = issuedLog();
  const dummy = randomBytes(12).toString("hex");
  try {
    view.applyEntities((await client.call("directory.subscribe", {})).entities);
    const inspect = await exercisePiTools(
      { client, view },
      {
        root,
        data: dataDir,
        store,
        folder: home,
        log,
        out: (text) => lines.push(text),
        ask: async () => dummy,
      },
    );
    const sessions = (await client.call("directory.subscribe", {})).entities.filter(
      (e) => e.kind === "session",
    );
    expect(sessions.map((s) => s.data.model)).toEqual(["other/reason/v2", "other/reason/v2"]);
    connection.close();
    await stop(server);
    log.push(server.stderr() + server.stdout());
    await inspect();
    for (const name of ["session processes", "session count", "storage", "logs", "configuration"])
      expect(lines).toContain("Passed " + name);
    expect(lines).toContain("Passed title");
    expect(lines.join("").includes(dummy)).toBe(false);
    const marker = join(dataDir, "marker");
    await writeFile(marker, dummy);
    await expect(inspect()).rejects.toThrow("Dummy value");
    await writeFile(marker, randomBytes(32).toString("base64url"));
    await inspect();
    await writeFile(
      join(dataDir, "logs", "agents.log"),
      JSON.stringify({ thinkingSignature: randomBytes(32).toString("base64url") }),
    );
    await inspect();
    const sessionFile = join(store, (await readdir(store))[0]!);
    await writeFile(sessionFile, JSON.stringify({ text: issued.token }));
    await expect(inspect()).rejects.toThrow("field text");
    await writeFile(sessionFile, "{}");
    log.push(issued.token);
    await expect(inspect()).rejects.toThrow("server output");
    const toolsMarker = join(root, "tools", "marker");
    await writeFile(toolsMarker, issued.token);
    await expect(inspect()).rejects.toThrow("marker, field contents");
    await unlink(toolsMarker);
    const signature = randomBytes(32).toString("base64url");
    const content = { thinkingSignature: signature, other: "prefix" + issued.token + "suffix" };
    await writeFile(marker, JSON.stringify({ message: { content: [content] } }));
    await expect(inspect()).rejects.toThrow(
      new Error("storage: Issued tool token in marker, field message.content[0].other."),
    );
    await unlink(marker);
    const dbPath = join(dataDir, "server.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("CREATE TABLE sample(note TEXT)");
      const size = Number(db.prepare("PRAGMA page_size").get()?.page_size);
      db.prepare("INSERT INTO sample VALUES (?)").run(
        ".".repeat(900) + issued.token + ".".repeat(size - 39),
      );
    } finally {
      db.close();
    }
    expect((await readFile(dbPath)).includes(issued.token)).toBe(false);
    await expect(inspect()).rejects.toThrow("server.db, field sample.note");
  } finally {
    connection.close();
    if (server.child.exitCode === null) await stop(server);
  }
}, 20000);

test.each(["unexpected", "config", "collision"])(
  "the person's tools check judges %s without starting Pi",
  async (setup) => {
    if (setup === "config") await writeFile(join(home, "settings.json"), "null");
    if (setup === "collision")
      await writeFile(join(home, "mcp.json"), '{"mcpServers":{"whaleshark":{}}}');
    await mkdir(dataDir);
    const { log, issued } = issuedLog();
    const dummy = randomBytes(12).toString("hex");
    log.dummy = dummy;
    const call = () => {
      throw new Error(
        "lost contact\n" + issued.token + " " + dummy + " " + issued.token + "x".repeat(210),
      );
    };
    const lines: string[] = [];
    const run = exercisePiTools(
      { client: { call } as unknown as ClientConnection, view: new CheckView() },
      {
        root,
        data: dataDir,
        store: join(root, "sessions"),
        folder: home,
        log,
        out: (text) => lines.push(text),
        ask: async () => dummy,
      },
    );
    if (setup === "collision") {
      await expect(run).rejects.toThrow("Skipped");
      expect(lines).toEqual([]);
      return;
    }
    const inspect = await run;
    if (setup === "config") {
      await expect(inspect()).rejects.toThrow("Pi setup: Invalid Pi configuration.");
      expect(lines).toContain("Configuration unverified: Pi setup: Invalid Pi configuration.");
      return;
    }
    await expect(inspect()).rejects.toThrow("Pi setup: lost contact");
    expect(lines.join("").includes(issued.token)).toBe(false);
    expect(lines.join("").includes(dummy)).toBe(false);
    const failure = lines.find((line) => line.startsWith("FAIL Pi setup"))!;
    expect(failure).toContain("lost contact [hidden] [hidden] [hidden]");
    expect(failure).toHaveLength(200);
    for (const name of ["storage", "logs", "configuration"])
      expect(lines).toContain("Passed " + name);
  },
);

test("the person's log check recognises tokens and dummy values split between writes", () => {
  const dummy = randomBytes(10).toString("hex");
  for (const text of [dummy, randomBytes(32).toString("base64url")]) {
    const log = new PiCheckLog();
    log.dummy = dummy;
    if (text !== dummy) log.observer.receive(hash("sha256", text));
    log.push(text.slice(0, 10));
    expect(log.leaked).toBe(false);
    log.push(text.slice(10));
    expect(log.leaked).toBe(true);
  }
});

test.each(["x".repeat(4200), 'before "quoted" text'])(
  "identifies nested fields in JSON and JSONL without quoting their values %#",
  (prefix) => {
    const log = new PiCheckLog();
    const { token, grant } = new TokenStore().issue("test", 0);
    log.observer.receive(grant.hash.toString("hex"));
    const entry = { message: { content: [{ text: prefix + token }] } };
    for (const value of [JSON.stringify(entry, null, 2), "{}\n" + JSON.stringify(entry) + "\n"])
      expect(() => log.inspect("/scratch/session.jsonl", value)).toThrow(
        new Error("Issued tool token in session.jsonl, field message.content[0].text."),
      );
  },
);

test("Pi requires two distinct grants and checks arguments and environment by value", async () => {
  const log = new PiCheckLog();
  const tokens = new TokenStore();
  const one = tokens.issue("a", 0);
  const digest = one.grant.hash.toString("hex");
  for (const value of [null, digest.slice(1), "x".repeat(64), digest + "0", digest, digest])
    log.observer.receive(value);
  expect(log.count).toBe(1);
  await expect(checkPiProcesses(dataDir, log, root)).rejects.toThrow("Missing issued token hashes");
  log.observer.receive(tokens.issue("b", 0).grant.hash.toString("hex"));
  await makeProcesses();
  await checkPiProcesses(dataDir, log, root);
  for (const part of ["cmdline", "environ"]) {
    const file = join(root, "2", part);
    await writeFile(file, one.token);
    await expect(checkPiProcesses(dataDir, log, root)).rejects.toThrow(
      "issued token in arguments or environment",
    );
    await writeFile(file, "safe");
  }
  expect(() =>
    log.inspect("/scratch/" + one.token, JSON.stringify({ [one.token]: one.token })),
  ).toThrow(new Error("Issued tool token in [hidden], field [hidden]."));
});

async function makeProcesses() {
  await mkdir(join(dataDir, "agents"), { recursive: true });
  for (const pid of [2, 3]) {
    await mkdir(join(root, String(pid)));
    await writeFile(
      join(dataDir, "agents", String(pid)),
      JSON.stringify({ pid, group: pid, start: "100" }),
    );
    await writeFile(
      join(root, String(pid), "stat"),
      pid + " (pi) S 0 " + pid + " " + "0 ".repeat(16) + "100",
    );
    for (const part of ["cmdline", "environ"])
      await writeFile(join(root, String(pid), part), randomBytes(32).toString("base64url"));
  }
}

test.each(["gone process", "zombie", "changed start", "title helper"])(
  "Pi leaves a short inspection unverified for a %s",
  async (scenario) => {
    await makeProcesses();
    const log = new PiCheckLog();
    log.observer.receive(hash("sha256", "a"));
    log.observer.receive(hash("sha256", "b"));
    const proc = join(root, "2");
    const stat = join(proc, "stat");
    if (scenario === "gone process") await unlink(stat);
    if (scenario === "zombie") await writeFile(stat, "2 (pi) Z 0 2 " + "0 ".repeat(16) + "100");
    if (scenario === "changed start")
      await writeFile(stat, "2 (pi) S 0 2 " + "0 ".repeat(16) + "101");
    if (scenario === "title helper") await writeFile(join(proc, "cmdline"), "pi\0--no-session\0");
    await expect(checkPiProcesses(dataDir, log, root)).resolves.toBe(
      "Session processes unverified: 1 of 2 inspected, the others had ended",
    );
  },
);

test.each(["record", "cmdline", "environ"])("Pi fails for an invalid live %s", async (part) => {
  await makeProcesses();
  const log = new PiCheckLog();
  log.observer.receive(hash("sha256", "a"));
  log.observer.receive(hash("sha256", "b"));
  if (part === "record")
    await writeFile(join(dataDir, "agents", "2"), JSON.stringify({ pid: 2, group: 2 }));
  else if (part === "cmdline") await unlink(join(root, "2", part));
  else await writeFile(join(root, "2", part), "");
  await expect(checkPiProcesses(dataDir, log, root)).rejects.toThrow(
    part === "record" ? "Invalid session process record" : "Unreadable process",
  );
});
