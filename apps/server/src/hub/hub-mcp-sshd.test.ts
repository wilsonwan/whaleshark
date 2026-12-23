import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { httpDocs, serveDocs } from "../mcp/http-docs.ts";
import { holder, registerPhoneHooks, sshd, withoutSshd } from "../phones/test-phones-sshd.ts";
import { sshPortVariable } from "../phones/test-sshd.ts";
import { connect, dataDir, start, stop } from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";
import { hubMcpWord, hubSocketName } from "./program.ts";

const [lampId, deskId, kilnId] = ["1", "2", "3"].map(
  (digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`,
) as [string, string, string];
const opened = "WHALESHARK-HUB 1 open\n";
const key = "a-key-of-the-hub-only";

let docs: Awaited<ReturnType<typeof httpDocs>>;

const startHub = () => start("phones", { [sshPortVariable]: String(sshd.port) });

async function chooseItself(app: ProtocolClient): Promise<void> {
  const { entities } = await app.client.call("directory.subscribe", {});
  const machine = entities.find(({ kind }) => kind === "machine");
  if (machine?.kind !== "machine") throw new Error("The directory has no machine");
  const stamp = { at: Date.now(), count: 1, by: "test" };
  await app.client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value: machine.data.serverId!, stamp }],
  });
}

async function join1(app: ProtocolClient, computer: string) {
  const member = holder();
  const admitted = await app.client.call("hub.admit", {
    computer,
    name: "Lamp",
    key: Buffer.from(member.publicKey).toString("base64"),
  });
  expect(admitted.state).toBe("admitted");
  return member;
}

async function addDocs(app: ProtocolClient, computers: string[] | null): Promise<string> {
  const { server } = await app.client.call("hub.mcpAdd", {
    name: "tickets",
    enabled: true,
    transport: {
      kind: "http",
      url: docs.url,
      headers: {},
      auth: "none",
      secretHeaders: ["Authorization"],
    },
    computers,
  });
  await app.client.call("mcp.setSecret", {
    id: server.id,
    kind: "header",
    name: "Authorization",
    value: key,
  });
  return server.id;
}

const call = (id: number, server: string) =>
  `${JSON.stringify({ do: "call", id, session: 1, server, tool: "show_message", arguments: {} })}\n`;

function talk(child: ChildProcess) {
  const said = { text: "", ended: false };
  child.stdout!.on("data", (chunk: Buffer) => (said.text += chunk.toString()));
  child.once("close", () => (said.ended = true));
  child.stdin!.on("error", () => {});
  return { said, write: (text: string) => void child.stdin!.write(text) };
}

describe.skipIf(withoutSshd)("MCP servers of the hub over SSH", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  beforeEach(async () => void (docs = await httpDocs()));
  afterEach(() => docs.close());

  test("two computers use a server, a third may not, and a removed one is cut off in its call", async () => {
    let hub = await startHub();
    let app = await connect();
    await chooseItself(app);
    const [lamp, desk, kiln] = [
      await join1(app, lampId),
      await join1(app, deskId),
      await join1(app, kilnId),
    ];
    const server = await addDocs(app, [lampId, deskId]);
    const [one, two, three] = [lamp, desk, kiln].map((member) =>
      talk(member.spawn([], hubMcpWord)),
    ) as [ReturnType<typeof talk>, ReturnType<typeof talk>, ReturnType<typeof talk>];
    for (const { write } of [one, two, three]) write(call(1, server));
    for (const { said } of [one, two])
      await expect.poll(() => said.text, { timeout: 15_000 }).toMatch(/"is":"result","id":1/);
    await expect.poll(() => three.said.text, { timeout: 15_000 }).toMatch(/not available/);
    expect(three.said.text.startsWith(`${opened}{"is":"servers","servers":[]}\n`)).toBe(true);
    expect(statSync(join(dataDir, hubSocketName)).mode & 0o777).toBe(0o600);

    let left = false;
    docs.handle = (request, response) => {
      if (request.body?.method !== "tools/call") return serveDocs(request, response);
      response.once("close", () => (left = true));
    };
    one.write(call(7, server));
    await expect
      .poll(() => docs.received.filter(({ body }) => body?.method === "tools/call").length)
      .toBe(3);
    await app.client.call("hub.remove", { computer: lampId, name: "Lamp" });
    await expect.poll(() => left && one.said.ended, { timeout: 15_000 }).toBe(true);
    expect(one.said.text).not.toMatch(/"id":7/);
    expect((await lamp.run(hubMcpWord)).stderr).toMatch(/Permission denied/);
    expect(two.said.ended).toBe(false);

    docs.handle = serveDocs;
    await stop(hub);
    await expect.poll(() => two.said.ended, { timeout: 15_000 }).toBe(true);
    expect((await desk.run(hubMcpWord)).stdout).toBe("WHALESHARK-HUB 1 not-running\n");
    hub = await startHub();
    app = await connect();
    const again = talk(desk.spawn([], hubMcpWord));
    again.write(call(1, server));
    await expect.poll(() => again.said.text, { timeout: 15_000 }).toMatch(/"is":"result","id":1/);
    const logged = hub.stderr() + one.said.text + two.said.text + three.said.text;
    expect(logged).not.toContain(key);
  });

  test("only the exact word opens the servers, and they take nothing but their requests", async () => {
    await startHub();
    const app = await connect();
    await chooseItself(app);
    const lamp = await join1(app, lampId);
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
