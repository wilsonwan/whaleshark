import type { ChildProcess } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { serveDocs } from "../mcp/http-docs.ts";
import { registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import { connect, dataDir, root, stop } from "../test-session-server.ts";
import { connectProtocolClient, startTestServer } from "../test-support.ts";
import { hubMcpWord, hubSocketName } from "./program.ts";
import {
  addDocs,
  call,
  docs,
  key,
  lampId,
  opened,
  registerDocsHooks,
} from "./test-hub-mcp-sshd.ts";
import {
  admitHolder,
  chooseHub,
  chooseItself,
  joinHub,
  serverId,
  startHub,
} from "./test-hub-sshd.ts";

const [deskId, kilnId] = ["2", "3"].map(
  (digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`,
) as [string, string];

function talk(child: ChildProcess) {
  const said = { text: "", ended: false };
  child.stdout!.on("data", (chunk: Buffer) => (said.text += chunk.toString()));
  child.once("close", () => (said.ended = true));
  child.stdin!.on("error", () => {});
  return { said, write: (text: string) => void child.stdin!.write(text) };
}

describe.skipIf(withoutSshd)("MCP servers of the hub over SSH", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  registerDocsHooks();

  test("two computers use a server, a third may not, and a removed one is cut off in its call", async () => {
    let hub = await startHub();
    let app = await connect();
    await chooseItself(app);
    const [lamp, desk, kiln] = [
      await admitHolder(app, lampId),
      await admitHolder(app, deskId),
      await admitHolder(app, kilnId),
    ];
    const server = await addDocs(app, [lampId, deskId]);
    const [one, two, three] = [lamp, desk, kiln].map((member) =>
      talk(member.spawn([], hubMcpWord)),
    ) as [ReturnType<typeof talk>, ReturnType<typeof talk>, ReturnType<typeof talk>];
    for (const { write } of [one, two, three]) write(call(1, server));
    for (const { said } of [one, two])
      await expect.poll(() => said.text, { timeout: 15_000 }).toMatch(/"is":"result","id":1/);
    await expect.poll(() => three.said.text, { timeout: 15_000 }).toMatch(/not available/);
    expect(
      three.said.text.startsWith(
        `${opened}{"is":"servers","servers":[],"traces":true,"apps":true}\n`,
      ),
    ).toBe(true);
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

  test("a session on another computer uses a server of the hub through its own server", async () => {
    await startHub();
    const app = await connect();
    await chooseItself(app);
    const data = join(root, "other-data");
    const otherHome = join(root, "other-home");
    mkdirSync(join(otherHome, "shop"), { recursive: true, mode: 0o700 });
    const other = startTestServer("sessions", ["run", "--data-dir", data], {
      env: { HOME: otherHome, WHALESHARK_FAKE_PACED: "0", WHALESHARK_TERMINAL_HOST: "detached" },
    });
    await other.waitForLog(/^Listening on /m);
    const desk = await connectProtocolClient(join(data, "server.sock"));
    try {
      await chooseHub(desk, await serverId(app));
      const computer = await joinHub(app, desk, "Desk");
      const server = await addDocs(app, [computer]);

      const path = join(otherHome, "shop");
      const { project } = await desk.client.call("projects.add", { path });
      await desk.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
      const startSession = async () => {
        const { session } = await desk.client.call("sessions.start", {
          project: project.id,
          agent: "fake",
        });
        await desk.client.call("sessions.send", { session: session.id, text: "tools-relay" });
      };
      await startSession();
      await expect
        .poll(() => docs.received.map(({ body }) => body?.method), { timeout: 15_000 })
        .toContain("tools/list");
      const { mcpHere } = await desk.client.call("hub.subscribe", {});
      expect(mcpHere).toMatchObject({
        state: "open",
        servers: [{ id: server, name: "tickets", status: "ok" }],
      });
      expect(docs.received.every(({ headers }) => headers.authorization === key)).toBe(true);
      expect(other.stderr() + JSON.stringify([mcpHere, desk.events])).not.toContain(key);

      const asked = docs.received.length;
      await app.client.call("hub.mcpShare", { server, computers: [] });
      await expect
        .poll(async () => (await desk.client.call("hub.subscribe", {})).mcpHere?.servers)
        .toEqual([]);
      await startSession();
      await expect.poll(() => other.stderr()).toMatch(/Started the session[^]*Started the session/);
      expect(docs.received.slice(asked).filter(({ method }) => method !== "DELETE")).toEqual([]);
    } finally {
      desk.close();
    }
  });
});
