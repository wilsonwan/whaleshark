import { TokenStore } from "../apps/server/src/tools/tokens.ts";
import { hash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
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
import { exercisePiTools, PiCheckLog } from "./pi-tools-check.ts";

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
      const signature = randomBytes(32).toString("base64url");
      const content = { thinkingSignature: signature, other: "prefix" + issued.token + "suffix" };
      await writeFile(join(dataDir, "marker"), JSON.stringify({ message: { content: [content] } }));
      await expect(inspect()).rejects.toThrow(
        new Error("Issued tool token in marker, field other."),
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
