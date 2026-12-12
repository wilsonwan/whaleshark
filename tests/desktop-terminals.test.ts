import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vite-plus/test";
import {
  connectProtocolClient,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
  type ProtocolClient,
} from "../apps/server/src/test-support";
import { writeTestShell } from "../apps/server/src/terminals/test-shell";
import { createTerminalServerSource, type Frame } from "../apps/web/src/terminals/source";
import { terminalProcesses } from "../scripts/smoke-terminals";
import { connectDesktop, live, until, type Desktop } from "./desktop-support";

afterAll(removeIsolatedEnvironment);
test("a real session terminal survives dropping the desktop socket", async () => {
  const folder = await temporaryFolder();
  const home = join(folder.path, "home");
  const work = join(home, "project");
  const dataDir = join(folder.path, "data");
  mkdirSync(work, { recursive: true });
  mkdirSync(dataDir);
  const socket = join(dataDir, "server.sock");
  const shell = writeTestShell(join(folder.path, "bin"));
  const processes = terminalProcesses(dataDir, shell);
  const server = startTestServer("sessions", ["run", "--data-dir", dataDir], {
    env: { HOME: home, SHELL: shell, WHALESHARK_TERMINAL_HOST: "detached" },
  });
  let desktop: Desktop | undefined;
  let client: ProtocolClient | undefined;
  try {
    await server.waitForLog(/^Listening on /m);
    client = await connectProtocolClient(socket);
    const { project } = await client.client.call("projects.add", { path: work });
    await client.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
    const { session } = await client.client.call("sessions.start", {
      project: project.id,
      agent: "fake",
    });
    desktop = connectDesktop(socket);
    const source = createTerminalServerSource(desktop.server);
    const connection = await live(desktop);
    const port = source("local", connection, session.id);
    expect(await port.list()).toEqual({ ok: true, value: { terminals: [] } });
    const created = await port.create({ cols: 80, rows: 24 });
    if (!created.ok) throw Error(created.failure.message);
    const id = created.value.terminal.id;
    let text = "";
    const read = (frame: Frame) => {
      if (frame instanceof Uint8Array) text += new TextDecoder().decode(frame);
    };
    const first = port.attach(id, read);
    expect(await first.reply).toMatchObject({ ok: true });
    await until(() => text.includes("ws$ "), "the prompt");
    expect(processes.running()).toHaveLength(2);
    expect(await port.input(id, "hello\r")).toMatchObject({ ok: true });
    await until(() => text.includes("got hello"), "shell output");
    desktop.dropSocket();
    const next = source("local", await live(desktop, connection), session.id);
    await first.detach();
    expect(await next.list()).toMatchObject({ ok: true, value: { terminals: [{ id }] } });
    text = "";
    const second = next.attach(id, read);
    expect(await second.reply).toMatchObject({ ok: true });
    await until(() => text.includes("got hello"), "the saved screen");
    expect(await next.input(id, "again\r")).toMatchObject({ ok: true });
    await until(() => text.includes("got again"), "live output after reconnect");
    await second.detach();
  } finally {
    desktop?.close();
    client?.close();
    server.child.kill("SIGTERM");
    await server.exited;
    await processes.stop();
    await folder.remove();
  }
}, 60000);
