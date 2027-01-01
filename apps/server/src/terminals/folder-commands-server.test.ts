import { createServer } from "node:net";
import { encodeHostMessage, preamble, terminalsSocketName } from "./host-protocol.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode, type Params } from "@whaleshark/protocol";
import { expect, test, onTestFinished } from "vite-plus/test";
import { Programs } from "../program.ts";
import { TerminalHost } from "./host.ts";
import { connect, dataDir, entityData, folder, refusal, stop } from "../test-session-server.ts";
import {
  addProject,
  startTerminalServer,
  terminalClient,
  useTerminalServers,
} from "./test-terminal-server.ts";

useTerminalServers();

test("adopting an older host keeps its terminals but hides folder commands", async () => {
  mkdirSync(dataDir, { mode: 0o700 });
  const running = {
    id: "existing",
    number: 1,
    target: { session: "s" },
    name: "Terminal 1",
    folder,
    title: null,
    startedBy: "user" as const,
    cols: 80,
    rows: 24,
    state: "running" as const,
    offset: 0,
    agentInputAt: null,
    createdAt: 1,
  };
  const host = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.write(preamble);
    socket.write(
      encodeHostMessage({ type: "hello", hostProtocol: 1, pid: 4321, terminals: [running] }),
    );
  });
  await new Promise<void>((resolve) => host.listen(join(dataDir, terminalsSocketName), resolve));
  onTestFinished(() => {
    host.close();
  });
  await startTerminalServer();
  const { client } = await terminalClient();
  expect((await client.call("terminals.list", {})).terminals).toMatchObject([
    { id: "existing", state: "running" },
  ]);
  expect((await client.ready).features).not.toContain("folder-commands");
  expect((await client.ready).features).not.toContain("worktree-setup");
  expect((await client.ready).features).not.toContain("worktree-archive-command");
}, 60000);

test("an archived session cannot start a saved command", async () => {
  await startTerminalServer();
  const owner = await terminalClient();
  const project = await addProject(owner, folder);
  const command = { name: "Build", line: "make" };
  await owner.client.call("projects.setChoices", { project, commands: [command] });
  const { session } = await owner.client.call("sessions.start", { project, agent: "fake" });
  const target = { session: session.id };
  await owner.client.call("sessions.archive", { session: session.id, archived: true });
  expect(
    await refusal(owner.client.call("terminals.create", { target, command, cols: 80, rows: 24 })),
  ).toMatchObject({ code: "session_archived" });
  expect((await owner.client.call("terminals.list", { target })).terminals).toEqual([]);
}, 60000);

test("Run keeps the Windows script refusal and the saved text without opening a terminal", async () => {
  mkdirSync(dataDir, { mode: 0o700 });
  const host = new TerminalHost({
    dataDir,
    system: new Programs(true, {
      isFile: () => false,
      checkExecute: () => {},
      readLauncher: () => undefined,
    }),
    log: () => {},
    exit: () => {},
  });
  await host.listen();
  try {
    const server = await startTerminalServer();
    const owner = await terminalClient();
    const project = await addProject(owner, folder);
    const command = { name: "Build", line: "#!/bin/sh  " };
    await owner.client.call("projects.setChoices", { project, commands: [command] });
    const { session } = await owner.client.call("sessions.start", { project, agent: "fake" });
    const target = { session: session.id };
    const run = (saved: typeof command) =>
      refusal(
        owner.client.call("terminals.create", { target, command: saved, cols: 80, rows: 24 }),
      );
    expect(await run({ ...command, line: command.line.trim() })).toMatchObject({
      code: errorCode.notFound,
    });
    expect(await run({ ...command, name: "Other" })).toMatchObject({ code: errorCode.notFound });
    expect(await run(command)).toEqual({
      code: errorCode.unsupported,
      message:
        "Windows cannot run a script beginning with #! here. Enter a PowerShell command instead.",
    });
    expect(host.terminals).toEqual([]);
    expect((await owner.client.call("terminals.list", { target })).terminals).toEqual([]);
    expect((await entityData(await connect(), "project", project)).commands).toEqual([command]);
    await stop(server);
  } finally {
    host.end("after the test");
  }
}, 60000);

test("a saved command survives restart, runs once per session and can run again after exit", async () => {
  const server = await startTerminalServer();
  const owner = await terminalClient();
  expect((await owner.client.ready).features).toContain("folder-commands");
  writeFileSync(join(folder, "package.json"), JSON.stringify({ scripts: { Build: "pwd" } }));
  writeFileSync(join(folder, "Makefile"), "Build:\n\tpwd\n");
  writeFileSync(join(folder, "justfile"), "Build:\n    pwd\n");
  const project = await addProject(owner, folder);
  const first = await owner.client.call("sessions.start", { project, agent: "fake" });
  const target = { session: first.session.id };
  expect(
    await refusal(
      owner.client.call("terminals.create", {
        target,
        cols: 80,
        rows: 24,
        command: { name: "Build", line: "pwd" },
      }),
    ),
  ).toMatchObject({ code: "not_found" });
  expect((await owner.client.call("terminals.list", {})).terminals).toEqual([]);
  const command = {
    name: "Build",
    line: `printf '%s\\n' 'two words & $HOME'; pwd; read answer; exit 7`,
  };
  await owner.client.call("projects.setChoices", { project, commands: [command] });
  await owner.client.call("projects.setChoices", { project, icon: "" });
  await stop(server);
  await startTerminalServer();
  const a = await terminalClient();
  const b = await terminalClient();
  const start = async () =>
    (await a.client.call("sessions.start", { project, agent: "fake" })).session.id;
  const session = await start();
  const params = { target: { session }, cols: 80, rows: 24, command };
  await a.client.call("terminals.list", { watch: true });
  const [one, two] = await Promise.all(
    [a, b].map((c) => c.client.call("terminals.create", params)),
  );
  const { id } = one!.terminal;
  expect(two!.terminal.id).toBe(id);
  expect(one!.terminal).toMatchObject({ name: "Build", folder, startedBy: "user" });
  expect((await a.client.call("server.activity", {})).busy).toBe(true);
  await a.client.call("terminals.attach", { terminal: id, transfer: 1 });
  await a.waitForText(1, "two words & $HOME");
  await a.waitForText(1, folder);
  expect(
    (await b.client.call("terminals.create", { ...params, target: { session: await start() } }))
      .terminal.id,
  ).not.toBe(id);
  params.command = { ...command, name: "Renamed" };
  await a.client.call("projects.setChoices", { project, commands: [params.command] });
  expect((await b.client.call("terminals.create", params)).terminal.id).toBe(id);
  await a.client.call("terminals.input", { terminal: id, data: "done\r" });
  await a.waitForEvent(
    "terminals.changed",
    ({ terminal }) => terminal.id === id && terminal.exit?.code === 7,
  );
  expect((await a.client.call("terminals.create", params)).terminal.id).not.toBe(id);
  await a.client.call("projects.setChoices", { project, commands: [] });
  expect(await refusal(b.client.call("terminals.create", params))).toMatchObject({
    code: "not_found",
    message:
      "This command changed or was removed, so it didn’t run. Check the folder’s saved commands and choose one again.",
  });
}, 60000);

test("a stale command list cannot replace a save from another device", async () => {
  const server = await startTerminalServer();
  const owner = await terminalClient();
  const project = await addProject(owner, folder);
  const first = { name: "Build", line: "make" };
  const second = { name: "Test", line: "make test" };
  await owner.client.call("projects.setChoices", { project, commands: [first] });
  const phone = await terminalClient();
  const save = (expectedCommands: (typeof first)[]) =>
    phone.client.call("projects.setChoices", {
      project,
      expectedCommands,
      commands: [...expectedCommands, second],
    });
  expect(await refusal(save([]))).toMatchObject({ code: "conflict" });
  await save([first]);
  await stop(server);
  await startTerminalServer();
  expect(await entityData(await connect(), "project", project)).toMatchObject({
    commands: [first, second],
  });
}, 60000);

test("the address of a page outlives a restart and clients that do not know it", async () => {
  const server = await startTerminalServer({ SHELL: "/bin/sh" });
  const owner = await terminalClient();
  expect((await owner.client.ready).features).toContain("command-pages");
  const project = await addProject(owner, folder);
  const page = "http://localhost:5173/admin";
  const docsPage = "http://127.0.0.1:4000/";
  const dev = { name: "Dev", line: "read answer" };
  const docs = { name: "Docs", line: "make docs" };
  await owner.client.call("projects.setChoices", {
    project,
    commands: [
      { ...dev, page },
      { ...docs, page: docsPage },
    ],
  });
  await stop(server);
  await startTerminalServer({ SHELL: "/bin/sh" });
  const old = await terminalClient();
  const saved = async () => (await entityData(await connect(), "project", project)).commands;
  const save = (commands: object[], expectedCommands?: object[]) =>
    old.client.call("projects.setChoices", {
      project,
      commands,
      expectedCommands,
    } as Params<"projects.setChoices">);
  expect(await saved()).toEqual([
    { ...dev, page },
    { ...docs, page: docsPage },
  ]);

  const test = { name: "Test", line: "make test" };
  await save([dev, docs, test], [dev, docs]);
  expect(await saved()).toEqual([{ ...dev, page }, { ...docs, page: docsPage }, test]);
  const renamed = { ...dev, name: "Serve" };
  const changed = { ...docs, line: "make book" };
  await save([test, renamed, changed], [dev, docs, test]);
  expect(await saved()).toEqual([test, { ...renamed, page }, { ...changed, page: docsPage }]);
  const copy = { ...dev, name: "Again" };
  await save([test, renamed, changed, copy], [test, renamed, changed]);
  expect(await saved()).toEqual([test, { ...renamed, page }, { ...changed, page: docsPage }, copy]);

  const { session } = await old.client.call("sessions.start", { project, agent: "fake" });
  const start = () =>
    old.client.call("terminals.create", {
      target: { session: session.id },
      cols: 80,
      rows: 24,
      command: renamed,
    });
  const [first, second] = await Promise.all([start(), start()]);
  expect(second.terminal.id).toBe(first.terminal.id);
  expect(first.terminal.command).toEqual(renamed);

  const withNull = { ...renamed, page: null };
  expect(await refusal(save([withNull], [test, withNull, changed, copy]))).toMatchObject({
    code: "conflict",
  });
  const outdated = { ...renamed, page: "http://localhost:3000/" };
  expect(await refusal(save([withNull], [test, outdated, changed, copy]))).toMatchObject({
    code: "conflict",
  });
  await save([withNull, changed], [{ ...test, page: null }, { ...renamed, page }, changed, copy]);
  expect(await saved()).toEqual([renamed, { ...changed, page: docsPage }]);
}, 60000);

test("setup follows explicit approval and survives only unchanged commands on older clients", async () => {
  const server = await startTerminalServer();
  const owner = await terminalClient();
  expect((await owner.client.ready).features).toContain("worktree-setup");
  const project = await addProject(owner, folder);
  const dev = { name: "Dev", line: "make dev" };
  const page = "http://localhost:3000/";
  const install = { name: "Install", line: "make install" };
  const approved = { ...dev, page, setup: true };
  const older = await connect(undefined, "worktree-setup");
  const oldSave = (commands: (typeof dev)[], expectedCommands: (typeof dev)[]) =>
    older.client.call("projects.setChoices", { project, commands, expectedCommands });
  const choices = (
    commands: Params<"projects.setChoices">["commands"],
    expectedCommands?: Params<"projects.setChoices">["expectedCommands"],
  ) => owner.client.call("projects.setChoices", { project, commands, expectedCommands });
  const saved = async () => (await entityData(await connect(), "project", project)).commands;
  await choices([approved, install]);
  expect(await saved()).toEqual([approved, install]);
  await oldSave([install, dev], [dev, install]);
  expect(await saved()).toEqual([install, approved]);
  const switched = { ...install, setup: true };
  await choices([switched, dev], [{ ...install, setup: false }, approved]);
  expect(await saved()).toEqual([switched, { ...dev, page }]);
  expect(await refusal(choices([dev], [install, approved]))).toMatchObject({ code: "conflict" });
  expect(await refusal(choices([dev], [{ ...install, setup: false }, dev]))).toMatchObject({
    code: "conflict",
  });
  await choices([{ ...install, setup: false }, dev], [switched, dev]);
  expect(await saved()).toEqual([install, { ...dev, page }]);

  await choices([install, approved]);
  const edited = { ...dev, line: "make other" };
  await oldSave([install, edited], [install, dev]);
  expect(await saved()).toEqual([install, { ...edited, page }]);
  await choices([install, approved]);
  const renamed = { ...dev, name: "Run" };
  await oldSave([install, renamed], [install, dev]);
  expect(await saved()).toEqual([install, { ...renamed, page }]);
  await choices([switched, renamed]);
  await stop(server);
  await startTerminalServer();
  expect(await saved()).toEqual([switched, { ...renamed, page }]);
}, 60000);

test("a stale terminal request cannot use a pending, changed or revoked repository command", async () => {
  await startTerminalServer();
  const owner = await terminalClient();
  const { client } = owner;
  const file = join(folder, "whaleshark.json");
  const command = { name: "Where", line: "pwd" };
  const save = (page: string) =>
    writeFileSync(file, JSON.stringify({ commands: [{ ...command, page }] }));
  const page = "http://localhost:3000/";
  save(page);
  const project = await addProject(owner, folder);
  const { session } = await client.call("sessions.start", { project, agent: "fake" });
  const target = { session: session.id };
  const run = () => client.call("terminals.create", { target, command, cols: 80, rows: 24 });
  const review = (allow: boolean) =>
    client.call("projects.reviewRepositoryCommand", {
      project,
      command: { ...command, page },
      allow,
    });
  expect(await refusal(run())).toMatchObject({ code: "not_found" });
  await review(true);
  save("http://localhost:3001/");
  expect(await refusal(run())).toMatchObject({ code: "not_found" });
  expect(await refusal(review(true))).toMatchObject({ code: "conflict" });
  expect((await client.call("terminals.list", { target })).terminals).toEqual([]);
  save(page);
  const { terminal } = await run();
  expect(terminal).toMatchObject({ folder, command });
  await review(false);
  expect(await refusal(run())).toMatchObject({ code: "not_found" });
  expect((await client.call("terminals.list", { target })).terminals.map((t) => t.id)).toEqual([
    terminal.id,
  ]);
}, 60000);

test("cleanup transfers without losing setup, rejects stale approval and survives a restart and unchanged old edits", async () => {
  const server = await startTerminalServer();
  const owner = await terminalClient();
  expect((await owner.client.ready).features).toContain("worktree-archive-command");
  const project = await addProject(owner, folder);
  const first = {
    name: "Dev",
    line: "make dev",
    setup: true,
    waitForSetup: true,
    page: "http://localhost:3000/",
  };
  const both = { ...first, cleanup: true };
  const other = { name: "Stop", line: "make stop" };
  const cleanup = { ...other, cleanup: true };
  const save = (
    commands: Params<"projects.setChoices">["commands"],
    expectedCommands?: Params<"projects.setChoices">["expectedCommands"],
  ) => owner.client.call("projects.setChoices", { project, commands, expectedCommands });
  const saved = async () => (await entityData(await connect(), "project", project)).commands;
  await save([both, other]);
  expect(await saved()).toEqual([both, other]);
  await save([first, cleanup], [both, { ...other, cleanup: false }]);
  expect(await saved()).toEqual([first, cleanup]);
  expect(await refusal(save([both, other], [both, other]))).toMatchObject({ code: "conflict" });
  expect(await refusal(save([both, other], [first, { ...other, cleanup: false }]))).toMatchObject({
    code: "conflict",
  });
  await save([first, { ...other, cleanup: false }], [first, cleanup]);
  expect(await saved()).toEqual([first, other]);
  await save([first, cleanup]);
  await stop(server);
  await startTerminalServer();
  expect(await saved()).toEqual([first, cleanup]);
  const old = await connect(undefined, "worktree-archive-command");
  await old.client.call("projects.setChoices", {
    project,
    commands: [other, first],
    expectedCommands: [first, other],
  });
  expect(await saved()).toEqual([cleanup, first]);
  for (const edit of [
    { ...other, line: "make down" },
    { ...other, name: "Down" },
  ]) {
    await (
      await connect()
    ).client.call("projects.setChoices", { project, commands: [cleanup, first] });
    await old.client.call("projects.setChoices", {
      project,
      commands: [edit, first],
      expectedCommands: [other, first],
    });
    expect(await saved()).toEqual([edit, first]);
  }
}, 60000);
