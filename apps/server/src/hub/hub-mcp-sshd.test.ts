import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import { connect, dataDir } from "../test-session-server.ts";
import { hubMcpWord, hubSocketName } from "./program.ts";
import { addDocs, call, docs, lampId, opened, registerDocsHooks } from "./test-hub-mcp-sshd.ts";
import { admitHolder, chooseItself, startHub } from "./test-hub-sshd.ts";

describe.skipIf(withoutSshd)("MCP servers of the hub over SSH", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  registerDocsHooks();

  test("only the exact word opens the servers, and they take nothing but their requests", async () => {
    await startHub();
    const app = await connect();
    await chooseItself(app);
    const lamp = await admitHolder(app, lampId);
    const server = await addDocs(app, null);
    for (const word of [
      ` ${hubMcpWord}`,
      `${hubMcpWord} `,
      `${hubMcpWord}\n`,
      `${hubMcpWord};id`,
      `${hubMcpWord} --data-dir /`,
      `env ${hubMcpWord}`,
      `'${hubMcpWord}'`,
      hubMcpWord.toUpperCase(),
    ])
      expect((await lamp.run(word, { input: call(1, server) })).stdout, word).toBe(
        "WHALESHARK-HUB 1 invalid\n",
      );
    for (const other of [
      '{"type":"hello","protocol":1}\n',
      `${JSON.stringify({ id: 1, method: "mcp.subscribe", params: {} })}\n`,
      `${JSON.stringify({ notices: [] })}\n`,
      "WHALESHARK-MEMBER 1 " + "f".repeat(32) + "\n",
      call(1, server).replace('"do"', '"command":"id","do"'),
    ]) {
      const { stdout } = await lamp.run(hubMcpWord, { input: other });
      expect(stdout.startsWith(opened)).toBe(true);
      expect(stdout.slice(opened.length)).toMatch(/^(\{"is":"servers"[^\n]*\n)?$/);
    }
    expect(docs.received).toEqual([]);
    expect(existsSync(join(dataDir, "hub-mcp"))).toBe(false);
    expect(readdirSync(dataDir)).toContain(hubSocketName);
  });
});
