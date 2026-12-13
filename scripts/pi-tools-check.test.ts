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
import { connectToServer, CheckView } from "./claude-code-check.ts";
import { exercisePiTools, PiCheckLog, checkPiProcesses } from "./pi-tools-check.ts";

useSessionServers();

test.each(["pi", "chosen", "pi-old", "pi-missing", "collision", "disabled"])(
  "the person's tools check with %s",
  async (setup) => {
    const store = join(root, "sessions");
    if (setup === "collision")
      await writeFile(join(home, "mcp.json"), '{"mcpServers":{"whaleshark":{}}}');
    if (setup === "disabled")
      await writeFile(join(home, "settings.json"), '{"extensions":["-builtin:mcp"]}');
    const server = await start(setup.startsWith("pi") ? setup : "pi", {
      PI_CODING_AGENT_SESSION_DIR: store,
    });
    const view = new CheckView(setup === "chosen" ? "other/reason/v2" : undefined);
    const connection = await connectToServer(socketPath, view, "pi-tools");
    const { client } = connection;
    const lines: string[] = [];
    const log = new PiCheckLog();
    const storeOfTokens = new TokenStore();
    const issued = storeOfTokens.issue("one", 0);
    log.observer.receive(issued.grant.hash.toString("hex"));
    log.observer.receive(storeOfTokens.issue("two", 0).grant.hash.toString("hex"));
    const dummy = randomBytes(12).toString("hex");
    try {
      view.applyEntities((await client.call("directory.subscribe", {})).entities);
      const run = exercisePiTools(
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
      if (setup !== "pi" && setup !== "chosen") {
        await expect(run).rejects.toThrow("Skipped");
        expect(server.stderr()).not.toContain("Started the agent process");
        return;
      }
      const inspect = await run;
      if (setup === "chosen") {
        const sessions = (await client.call("directory.subscribe", {})).entities.filter(
          (e) => e.kind === "session",
        );
        expect(sessions.map((s) => s.data.model)).toEqual(["other/reason/v2", "other/reason/v2"]);
      }
      connection.close();
      await stop(server);
      log.push(server.stderr() + server.stdout());
      await inspect();

      expect(lines).toContain("Passed session count, storage, logs and configuration checks");
      expect(lines.join("").includes(dummy)).toBe(false);
      await writeFile(join(dataDir, "marker"), dummy);
      await expect(inspect()).rejects.toThrow("Dummy value");
      await writeFile(join(dataDir, "marker"), randomBytes(32).toString("base64url"));
      await inspect();
      if (setup === "pi") {
        const logPath = join(dataDir, "logs", "agents.log");
        await writeFile(
          logPath,
          JSON.stringify({ thinkingSignature: randomBytes(32).toString("base64url") }),
        );
        await inspect();
        const sessionFile = join(store, (await readdir(store))[0]);
        await writeFile(sessionFile, JSON.stringify({ text: issued.token }));
        await expect(inspect()).rejects.toThrow("field text");
        await writeFile(sessionFile, "{}");
        log.push(issued.token);
        await expect(inspect()).rejects.toThrow("server output");
        const marker = join(root, "tools", "marker");
        await writeFile(marker, issued.token);
        await expect(inspect()).rejects.toThrow("marker, field contents");
        await unlink(marker);
      } else {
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
        return;
      }
      const signature = randomBytes(32).toString("base64url");
      const content = { thinkingSignature: signature, other: "prefix" + issued.token + "suffix" };
      await writeFile(join(dataDir, "marker"), JSON.stringify({ message: { content: [content] } }));
      await expect(inspect()).rejects.toThrow(
        new Error("Issued tool token in marker, field message.content[0].other."),
      );
    } finally {
      connection.close();
      if (server.child.exitCode === null) await stop(server);
    }
  },
  20000,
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
  await mkdir(join(dataDir, "agents"), { recursive: true });
  for (const pid of [1, 2]) {
    await mkdir(join(root, String(pid)));
    await writeFile(join(dataDir, "agents", String(pid)), JSON.stringify({ pid, start: "100" }));
    await writeFile(
      join(root, String(pid), "stat"),
      pid + " (pi) S 0 " + pid + " " + "0 ".repeat(16) + "100",
    );
    for (const part of ["cmdline", "environ"])
      await writeFile(join(root, String(pid), part), randomBytes(32).toString("base64url"));
  }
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
