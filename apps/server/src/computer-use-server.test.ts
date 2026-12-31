import { expect, test, vi } from "vite-plus/test";
import { folder, firstAgentPid } from "./test-session-server.ts";
import {
  useTerminalServers,
  startTerminalServer,
  terminalClient,
  addProject,
  createTerminal,
  attach,
  input,
} from "./terminals/test-terminal-server.ts";

vi.setConfig({ testTimeout: 120_000 });

useTerminalServers();

test("an agent, a terminal and a background job are accounted for on their own sessions", async () => {
  const server = await startTerminalServer();
  const client = await terminalClient();
  const project = await addProject(client, folder);
  const create = async () =>
    (await client.client.call("sessions.start", { project, agent: "fake" })).session.id;
  const agent = await create();
  const session = await create();
  await client.client.call("sessions.send", { session: agent, text: "slow" });
  await firstAgentPid(server, agent);
  const terminal = await createTerminal(client, { session });
  await attach(client, terminal.id, 1);
  expect(terminal).not.toHaveProperty("shellPid");
  const jobSession = await create();
  const job = await client.client.call("terminals.create", {
    target: { session: jobSession },
    cols: 80,
    rows: 24,
    job: "Tests",
  });
  await attach(client, job.terminal.id, 2);
  const result = await client.client.call("computer.use", {});
  expect(result.sessions.map((row) => row.session).sort()).toEqual(
    [agent, session, jobSession].sort(),
  );
  for (const row of result.sessions) expect(row.bytes).toBeGreaterThan(0);
});

test("a live terminal child can be interrupted or separately forced only in its own session", async () => {
  const server = await startTerminalServer({ SHELL: "/bin/sh" });
  const client = await terminalClient();
  const project = await addProject(client, folder);
  const start = async () =>
    (await client.client.call("sessions.start", { project, agent: "fake" })).session.id;
  const session = await start();
  const other = await start();
  await client.client.call("sessions.send", { session: other, text: "slow" });
  const agent = await firstAgentPid(server, other);
  const terminal = await createTerminal(client, { session });
  await client.client.call("terminals.attach", { terminal: terminal.id, transfer: 1 });
  const rows = async () => (await client.client.call("computer.processes", {})).processes;
  const stop = (stopToken: string, action: "interrupt" | "force", owner = session) =>
    client.client.call("computer.stopProcess", { session: owner, stopToken, action });
  for (const ignore of [false, true]) {
    const label = ignore ? "ignoring" : "listening";
    await input(
      client,
      terminal.id,
      `/bin/sh -c 'trap "${ignore ? "" : "exit 0"}" INT; echo ${label}-$$; while :; do :; done'\n`,
    );
    await client.waitForText(1, label + "-");
    await vi.waitFor(() => expect(client.text(1)).toMatch(new RegExp(label + "-[0-9]+")));
    const pid = Number(new RegExp(label + "-([0-9]+)").exec(client.text(1))![1]);
    const sample = await rows();
    const child = sample.find((row) => row.pid === pid)!;
    expect(child).toMatchObject({ session, kind: "child", stopToken: expect.any(String) });
    expect(sample.find((row) => row.id === child.parent)).toMatchObject({
      kind: "terminal",
      session,
    });
    const main = sample.find((row) => row.kind === "server")!;
    expect(main.stopToken).toBeUndefined();
    expect(sample.find((row) => row.pid === agent)).toMatchObject({
      kind: "agent",
      session: other,
      stopToken: expect.any(String),
    });
    expect(JSON.stringify(sample)).not.toContain(label + "-");
    await expect
      .poll(async () => (await rows()).find((row) => row.id === child.id)?.processor ?? 0, {
        timeout: 5000,
        interval: 200,
      })
      .toBeGreaterThan(0);
    await expect(stop(String(main.pid), "force")).rejects.toThrow();
    const token = child.stopToken!;
    await expect(stop(token, "force", other)).rejects.toThrow();
    if (ignore) {
      await expect(stop(token, "interrupt")).rejects.toThrow(/still running/);
      expect((await rows()).some((row) => row.id === child.id)).toBe(true);
      await stop(token, "force");
    } else await stop(token, "interrupt");
    await expect(stop(token, "force")).rejects.toThrow();
    const after = await rows();
    expect(after.some((row) => row.id === child.id)).toBe(false);
    expect(after.some((row) => row.session === other)).toBe(true);
  }
});
