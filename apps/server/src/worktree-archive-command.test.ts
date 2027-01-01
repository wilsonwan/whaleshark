import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode, maxNoticeLength, type Terminal } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import { MethodError } from "./method-error.ts";
import { SessionStore } from "./session-store.ts";
import { sender } from "./sessions.ts";
import { projectId, setup } from "./sessions-test-support.ts";
import { startTerminalServer, useTerminalServers } from "./terminals/test-terminal-server.ts";
import { isAlive } from "./terminals/test-terminals.ts";
import { connect, folder, home, root, timeline, turn } from "./test-session-server.ts";
import { cleanupFailure, WorktreeArchiveCommands } from "./worktree-archive-command.ts";
import { markFile } from "./worktree-presence.ts";

const wait = { timeout: 15_000 };
useTerminalServers();

test("the failure fits even with long output and removes controls and secrets before shortening", () => {
  const scrub = (text: string) => text.replaceAll("private-key", "[secret]");
  const result = cleanupFailure("Stop", "exited with code 4", scrub, {
    lines: ["first", "x".repeat(5000), "private-\x1b[31mkey\x1b[0m", "useful last line", ""],
    cut: true,
  });
  expect(result.length).toBeLessThanOrEqual(maxNoticeLength);
  expect(result).toContain("Output shortened");
  expect(result).toMatch(/\[secret\]\nuseful last line$/);
  expect(result).not.toContain("first");
  expect(cleanupFailure("Stop", "was interrupted", scrub)).toContain("Output unavailable");
});

test("a long launch reason is scrubbed and bounded before saving the notice", () => {
  const reason = "could not start. Host private-\x1b[31mkey\x1b[0m " + "x".repeat(maxNoticeLength);
  const text = cleanupFailure("Stop", reason, (value) =>
    value.replaceAll("private-key", "[secret]"),
  );
  expect(text).toContain("Host [secret]");
  expect(text).toContain("Output unavailable.");
  expect(text.length).toBeLessThanOrEqual(maxNoticeLength);
});

function scene(
  outcome:
    | "shutdown"
    | "running"
    | "lost"
    | "signal"
    | "success"
    | "failure"
    | MethodError = "running",
) {
  const h = setup({
    copies: true,
    closeTerminals: async () => {
      if (outcome === "shutdown") throw new Error("close failed");
    },
  });
  const { sessions } = h;
  const store = new SessionStore(h.db);
  const make = (branch: string) => {
    const tree = {
      id: randomUUID(),
      branch,
      folder: join(root, branch),
      repository: join(folder, ".git"),
      sessionFolder: join(root, branch, "src"),
    };
    const record = join(tree.repository, "worktrees", branch);
    write(tree.folder, ".git", "gitdir: " + record);
    write(record, "gitdir", join(tree.folder, ".git"));
    write(record, markFile, tree.id);
    write(tree.sessionFolder, "file");
    store.insertWorktree({
      ...tree,
      project: projectId,
      session: null,
      base: { kind: "current" },
      baseCommit: "0".repeat(40),
      state: "creating",
      created: 0,
      removed: null,
      lastTurnEnd: null,
    });
    return sessions.start({ project: projectId, agent: h.adapter.id }, { ...tree, state: "ready" })
      .session.id;
  };
  const starts: string[] = [];
  const open: Terminal[] = [];
  const command = { name: "Stop", line: "make stop" };
  const notify = vi.fn();
  const commands = new WorktreeArchiveCommands({
    store,
    approved: () => command,
    notify,
    log: (line) => h.logs.push(line),
    notice: (id, text) => sessions.addNotice(id, text, "cleanup"),
    terminals: {
      async create(target, size, startedBy, signal, _job, saved, automatic) {
        if (outcome instanceof MethodError) throw outcome;
        if (typeof automatic !== "object") throw new Error("Missing check");
        await automatic.beforeCleanup();
        signal!.throwIfAborted();
        starts.push(target.session!);
        const terminal: Terminal = {
          ...size,
          id: randomUUID(),
          target,
          startedBy,
          title: null,
          name: saved!.name,
          folder: automatic.folder,
          offset: 0,
          agentInputAt: null,
          createdAt: 0,
          state: outcome === "lost" || outcome === "running" ? outcome : "exited",
        };
        if (terminal.state === "exited")
          terminal.exit =
            outcome === "signal"
              ? { code: null, signal: "SIGTERM" }
              : { code: outcome === "success" ? 0 : 4, signal: null };
        open.push(terminal);
        return terminal;
      },
      list: () => open,
      watch: () => () => {},
      setupShell: () => undefined,
      close: async (id) => {
        expect(open.shift()?.id).toBe(id);
      },
      text: async () => ({ lines: ["private output"], cut: false }),
    },
  });
  sessions.archiveCommands = commands;
  const archive = (session: string, archived = true) => sessions.archive({ session, archived });
  return { ...h, make, starts, archive, commands, command, notify, open };
}

test("archiving the last copy runs once and restoring its owner cancels quietly", async () => {
  const h = scene();
  const session = h.make("shared");
  h.sessions.send({ session, text: "one" });
  await vi.waitFor(() => expect(h.opened).toHaveLength(1));
  h.report({ type: "reference", reference: "copy-me" });
  h.report({ type: "turn-ended", outcome: "done" });
  const copy = h.sessions.copySession({ session, item: h.items(session)[0]!.id }).session;
  await h.archive(session);
  expect(h.commands.inProject(projectId)).toBe(false);
  await h.archive(copy);
  await h.archive(copy);
  await vi.waitFor(() => expect(h.starts).toEqual([copy]));
  await h.archive(session, false);
  expect(h.commands.inProject(projectId)).toBe(false);
  expect(h.notify).not.toHaveBeenCalled();
});

test("writing again stops an active run before starting the agent, while an immediate Undo starts nothing", async () => {
  const h = scene();
  const session = h.make("writing");
  const archiving = h.archive(session);
  await h.archive(session, false);
  await archiving;
  expect(h.starts).toEqual([]);
  await h.archive(session);
  await vi.waitFor(() => expect(h.open).toHaveLength(1));
  const { pending } = h.sessions.send({ session, text: "Continue" });
  expect(h.sessions.isArchived(session)).toBe(true);
  expect(h.opened).toHaveLength(0);
  await pending;
  expect(h.open).toEqual([]);
  expect(h.sessions.isArchived(session)).toBe(false);
  await vi.waitFor(() => expect(h.opened).toHaveLength(1));
  h.report({ type: "turn-ended", outcome: "done" });
  expect(h.starts).toEqual([session]);
  expect(h.notify).not.toHaveBeenCalled();
});

test("queued approval cannot be silently replaced, and undo cancels the queue before a later archive", async () => {
  const h = scene();
  const a = h.make("one");
  const b = h.make("two");
  await h.archive(a);
  await vi.waitFor(() => expect(h.starts).toEqual([a]));
  await h.archive(b);
  await expect(h.sessions.removeWorktree(b, async () => ({ removed: true }))).rejects.toThrow(
    /cleanup/,
  );
  await h.archive(b, false);
  await h.archive(b);
  h.command.line = "make other";
  await h.archive(a, false);
  await vi.waitFor(() => expect(h.notify).toHaveBeenCalledTimes(1));
  expect(h.starts).toEqual([a]);
  expect(h.items(b)).toMatchObject([
    { kind: "notice", text: expect.stringContaining("could not start") },
  ]);
  expect(h.commands.inProject(projectId)).toBe(false);
});

test("a launch refusal explains the terminal limit only in the archived conversation", async () => {
  const message = "This connection already has 32 terminals, its most. Close one first.";
  const h = scene(new MethodError(errorCode.tooManyTerminals, message));
  const session = h.make("limit");
  await h.archive(session);
  await vi.waitFor(() => expect(h.commands.inProject(projectId)).toBe(false));
  expect(h.items(session)).toMatchObject([
    {
      kind: "notice",
      text: `Worktree cleanup “Stop” could not start. ${message}\nOutput unavailable.`,
    },
  ]);
  expect(h.notify).toHaveBeenCalledOnce();
  expect(JSON.stringify(h.notify.mock.calls)).not.toContain(message);
});

test("server shutdown reports interruption even for a run still queued", async () => {
  const h = scene();
  const active = h.make("active");
  const queued = h.make("queued");
  await h.archive(active);
  await vi.waitFor(() => expect(h.starts).toEqual([active]));
  await h.archive(queued);
  await h.commands.stop();
  expect(h.starts).toEqual([active]);
  expect(h.items(queued)).toMatchObject([
    { kind: "notice", text: expect.stringContaining("was interrupted") },
  ]);
  expect(h.notify).toHaveBeenCalledTimes(2);
});

test("shutdown failure prevents launch, reports once and releases the worktree", async () => {
  const h = scene("shutdown");
  const session = h.make("failure");
  await h.archive(session);
  await vi.waitFor(() => expect(h.commands.inProject(projectId)).toBe(false));
  expect(h.starts).toEqual([]);
  expect(h.items(session)).toMatchObject([
    { kind: "notice", text: expect.stringContaining("other commands") },
  ]);
  expect(h.notify).toHaveBeenCalledTimes(1);
});

test.each([
  ["failure", "code 4"],
  ["signal", "SIGTERM"],
  ["lost", "interrupted"],
] as const)(
  "a %s closes the terminal and puts output only in the conversation",
  async (outcome, reason) => {
    const h = scene(outcome);
    const session = h.make("service");
    await h.archive(session);
    await vi.waitFor(() => expect(h.commands.inProject(projectId)).toBe(false));
    expect(h.sessions.isArchived(session)).toBe(true);
    expect(h.open).toEqual([]);
    expect(h.items(session)).toMatchObject([
      { kind: "notice", text: expect.stringContaining(reason) },
    ]);
    expect(h.items(session)).toMatchObject([
      { kind: "notice", text: expect.stringContaining("private output") },
    ]);
    expect(h.notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        cause: "worktree-cleanup-failed",
        text: expect.stringContaining("Archived"),
      }),
    );
    expect(JSON.stringify(h.notify.mock.calls)).not.toContain("private output");
  },
);

test("the same automatic archive is quiet on success, skips a restricted caller and never runs in the main folder", async () => {
  const h = scene("success");
  const session = h.make("automatic");
  const caller = h.sessions.start({ project: projectId, agent: h.adapter.id }).session.id;
  const from = {
    [sender]: { session: caller, signal: new AbortController().signal, ceiling: "ask" as const },
  };
  await h.sessions.archive({ session, archived: true, ...from });
  expect(h.commands.inProject(projectId)).toBe(false);
  await h.archive(session, false);
  const saved = vi.fn();
  await h.sessions.archive({ session, archived: true }, saved);
  await h.archive(caller);
  await vi.waitFor(() => expect(h.commands.inProject(projectId)).toBe(false));
  expect(saved).toHaveBeenCalledOnce();
  expect(h.starts).toEqual([session]);
  expect(h.items(session)).toEqual([]);
  expect(h.open).toEqual([]);
  expect(h.notify).not.toHaveBeenCalled();
});

test("a queued run refuses a missing worktree mark and never recreates it", async () => {
  const h = scene();
  const a = h.make("busy");
  const b = h.make("moved");
  await h.archive(a);
  await vi.waitFor(() => expect(h.starts).toEqual([a]));
  await h.archive(b);
  write(join(folder, ".git", "worktrees", "moved"), markFile, "another");
  await h.archive(a, false);
  await vi.waitFor(() => expect(h.notify).toHaveBeenCalledOnce());
  expect(h.starts).toEqual([a]);
  expect(h.open).toEqual([]);
});

async function serverScene() {
  const env = { ...testGitEnvironment(root), GIT_CONFIG_GLOBAL: join(home, ".gitconfig") };
  initRepository(env, folder);
  write(folder, "app/file");
  commitAll(env, folder);
  await startTerminalServer({ ...env, SHELL: "/bin/sh", WHALESHARK_TERMINAL_HOST: "detached" });
  const peer = await connect();
  const { client } = peer;
  const {
    project: { id: project },
  } = await client.call("projects.add", { path: join(folder, "app") });
  await client.call("projects.setTrust", { project, trust: "trusted" });
  const make = async (branch: string) => {
    const {
      session: { id: session },
    } = await client.call("sessions.start", {
      project,
      agent: "fake",
      worktree: { base: { kind: "current" }, branch },
    });
    const tree = await client.call("sessions.worktree", { session });
    return { session, path: tree.sessionFolder };
  };
  const archive = (session: string, archived = true) =>
    client.call("sessions.archive", { session, archived });
  const open = async () => (await client.call("terminals.list", {})).terminals;
  return { peer, client, make, archive, project, open };
}

test("a saved command releases its port before cleanup records the project subfolder exactly once", async () => {
  const { peer, client, make, archive, project, open } = await serverScene();
  const { session, path } = await make("port");
  const output = join(root, "record");
  const server = {
    name: "Serve",
    line: `node -e 'const s=require("net").createServer(); s.listen(0,"127.0.0.1",()=>require("fs").writeFileSync("port",String(s.address().port)))'`,
  };
  const cleanup = {
    name: "Check",
    line: `node -e 'const fs=require("fs"),s=require("net").createServer();s.listen(Number(fs.readFileSync("port")),"127.0.0.1",()=>{fs.appendFileSync("${output}",process.cwd()+"\\n");s.close()})'`,
  };
  await client.call("projects.setChoices", {
    project,
    commands: [server, { ...cleanup, cleanup: true }],
  });
  const main = await client.call("sessions.start", { project, agent: "fake" });
  await archive(main.session.id);
  expect(await timeline(peer, main.session.id)).toEqual([]);
  await client.call("terminals.create", {
    target: { session },
    cols: 80,
    rows: 24,
    command: server,
  });
  await vi.waitFor(() => expect(existsSync(join(path, "port"))).toBe(true), wait);
  await archive(session);
  await archive(session);
  await vi.waitFor(() => expect(readFileSync(output, "utf8")).toBe(path + "\n"), wait);
  await vi.waitFor(async () => expect(await open()).toEqual([]), wait);
  expect(await timeline(peer, session)).toEqual([]);
  expect(path.endsWith("/app")).toBe(true);
  expect(path).not.toEqual(join(folder, "app"));
}, 60000);

test("cleanup runs serially, Undo drops a queued run and stops a running child before returning", async () => {
  const { peer, client, make, archive, project, open } = await serverScene();
  const a = await make("first");
  const b = await make("second");
  const c = await make("third");
  await client.call("projects.setChoices", {
    project,
    commands: [{ name: "Hold", line: "sleep 90 & echo $! > child; wait", cleanup: true }],
  });
  const child = (path: string) => Number(readFileSync(join(path, "child"), "utf8"));
  await archive(a.session);
  await vi.waitFor(() => expect(isAlive(child(a.path))).toBe(true), wait);
  await archive(b.session);
  await archive(c.session);
  expect(await open()).toHaveLength(1);
  await archive(b.session, false);
  await archive(a.session, false);
  expect(isAlive(child(a.path))).toBe(false);
  await vi.waitFor(() => expect(isAlive(child(c.path))).toBe(true), wait);
  expect(existsSync(join(b.path, "child"))).toBe(false);
  expect(await turn(peer, c.session, "folder")).toBe("done");
  expect(isAlive(child(c.path))).toBe(false);
  expect(await open()).toEqual([]);
  expect(await timeline(peer, a.session)).toEqual([]);
  expect(await timeline(peer, b.session)).toEqual([]);
}, 60000);
