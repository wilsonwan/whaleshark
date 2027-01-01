import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorCode, type FolderCommand, type Terminal } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { MethodError } from "./method-error.ts";
import { Programs } from "./program.ts";
import { readProcess } from "./process-stat.ts";
import { terminalVariable } from "./terminals/host-protocol.ts";
import { discoverWindowsShells, terminalShell, windowsLaunch } from "./terminals/shell.ts";
import { isAlive } from "./terminals/test-terminals.ts";
import { TestClock } from "./test-sessions.ts";
import { temporaryFolder } from "./test-support.ts";
import type { EventSender, Terminals } from "./terminals/terminals.ts";
import { WorktreeSetups } from "./worktree-setups.ts";

function holdLaunch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function scene(prefix = "term-", system?: Programs) {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  const clock = new TestClock();
  const session = "session";
  const worktree = {
    id: "worktree",
    branch: "topic",
    state: "ready" as const,
    folder: "/tree",
    sessionFolder: "/tree/app",
    repository: "/repo",
  };
  const conditions = {
    command: { name: "Build", line: "make" } as FolderCommand | undefined,
    available: true,
    busy: false,
    allowed: true,
    bash: false,
    launch: Promise.resolve(),
  };
  const all = new Map<string, Terminal>();
  const setupShell = vi.fn<Terminals["setupShell"]>();
  let send: EventSender;
  let count = 0;
  const launches: ReturnType<typeof terminalShell>[] = [];
  const create = vi.fn<Terminals["create"]>(
    async (target, size, startedBy, signal, _job, command, check) => {
      await conditions.launch;
      signal?.throwIfAborted();
      if (typeof check !== "function") throw new Error("Expected a worktree setup check.");
      check(worktree.sessionFolder);
      if (system) {
        const env = { Path: "D:\\Tools;C:\\Git\\cmd" };
        const choice = conditions.bash ? "git-bash" : "auto";
        const launch = windowsLaunch(choice, discoverWindowsShells(system, env, choice));
        launches.push(terminalShell(system, env, launch.shell, command!.line, launch.windowsShell));
      }
      const terminal: Terminal = {
        id: prefix + ++count,
        target,
        name: command!.name,
        command,
        title: null,
        folder: worktree.sessionFolder,
        startedBy,
        ...size,
        state: "running",
        offset: 0,
        agentInputAt: null,
        createdAt: clock.now(),
      };
      all.set(terminal.id, terminal);
      return terminal;
    },
  );
  const close = vi.fn(async (id: string) => {
    all.delete(id);
    send("terminals.removed", { terminal: id });
  });
  const errors: string[] = [];
  const connect = () =>
    new WorktreeSetups({
      cleanup: {
        busy: () => conditions.busy,
        addNoticeWith: (_session, _id, _line, save) => save(),
      },
      db,
      clock,
      log: (line) => errors.push(line),
      approved: () => conditions.command,
      sessions: {
        worktreeOf: () => ({
          project: "project",
          worktree: conditions.available ? worktree : { ...worktree, state: "missing" },
        }),
        inWorktree: (_session, work) => work(),
        canRunWorktreeSetup: () => conditions.allowed,
        checkTerminalCreation: () => {},
      },
      terminals: {
        settled: () => Promise.resolve(),
        watch(listener) {
          send = listener;
          return () => {};
        },
        list: () => [...all.values()],
        exitedAt: () => clock.now() - 10,
        setupShell,
        create,
        close,
      },
    });
  let manager = connect();
  onTestFinished(() => {
    manager.stop();
    expect(errors).toEqual([]);
  });
  return {
    clock,
    all,
    conditions,
    create,
    launches,
    close,
    setupShell,
    session,
    agent: (state: "running" | "succeeded" | "failed") => manager.agent(session, state),
    restart() {
      manager.stop();
      manager = connect();
    },
    start(agent = false, checkout?: () => void) {
      const source = agent
        ? { session: "caller", signal: new AbortController().signal }
        : undefined;
      const permission = manager.permission(source);
      checkout?.();
      manager.start(session, worktree.id, "project", permission, clock.now() - 100, [
        { kind: "checkout", state: "succeeded", elapsedMs: 47 },
      ]);
    },
    exit(id: string, code: number) {
      const terminal = all.get(id)!;
      terminal.state = "exited";
      terminal.exit = { code, signal: null };
      send("terminals.changed", { terminal });
    },
    cleaned: (id: string) => manager.cleaned(session, worktree.id, id, "Cleaned packages"),
    install: (cacheCleanup: string) => manager.afterCleanup({ session, cacheCleanup }),
    pending: async () => (await manager.read({ session })).pendingCleanup,
    read: async () => (await manager.read({ session })).setup!,
    retry: (attempt: string) => manager.retry({ session, attempt }),
    cancel: (attempt: string) => manager.cancel({ session, attempt }),
    history: () => db.prepare("SELECT snapshot FROM worktree_setup_attempts ORDER BY rowid").all(),
  };
}

test.each(["failed", "cancelled"])(
  "retrying a %s creation setup also handles a pending cleanup",
  async (state) => {
    const s = scene();
    s.start();
    const initial = await s.read();
    if (state === "failed") s.exit("term-1", 1);
    else await s.cancel(initial.attempt);
    expect((await s.read()).state).toBe(state);
    s.cleaned("latest");
    const { setup } = await s.retry(initial.attempt);
    expect(setup).toMatchObject({ cacheCleanup: "latest", fromStart: true, state: "running" });
    // The first setup is run again, so the agent still waits for the first message.
    expect(setup?.steps.at(-1)).toMatchObject({ kind: "agent", state: "pending" });
    await expect(s.install("latest")).rejects.toMatchObject({ code: errorCode.conflict });
    s.exit("term-2", 0);
    expect((await s.read()).state).toBe("succeeded");
    s.restart();
    expect(await s.pending()).toBeUndefined();
    expect(s.create).toHaveBeenCalledTimes(2);
  },
);

test("only the newest cleanup can start approved setup once, with no agent on retry or restart", async () => {
  const s = scene();
  s.start();
  await s.read();
  s.exit("term-1", 0);
  expect((await s.read()).state).toBe("succeeded");
  s.cleaned("old");
  s.cleaned("latest");
  s.restart();
  expect(await s.pending()).toBe("latest");
  await expect(s.install("old")).rejects.toMatchObject({ code: errorCode.conflict });
  s.conditions.busy = true;
  await expect(s.install("latest")).rejects.toMatchObject({ code: errorCode.sessionBusy });
  s.conditions.busy = false;
  const pause = holdLaunch();
  s.conditions.launch = pause.promise;
  const { setup } = await s.install("latest");
  await expect(s.install("latest")).rejects.toMatchObject({ code: errorCode.conflict });
  expect(s.create).toHaveBeenCalledTimes(2);
  s.conditions.command = undefined;
  pause.release();
  await vi.waitFor(async () => expect((await s.read()).state).toBe("failed"));
  expect(s.all.size).toBe(1);
  s.conditions.command = { name: "Install", line: "make install" };
  await s.retry(setup!.attempt);
  expect((await s.read()).steps.at(-1)).toMatchObject({ kind: "agent", state: "skipped" });
  s.exit("term-2", 0);
  expect((await s.read()).state).toBe("succeeded");
  s.restart();
  expect(await s.pending()).toBeUndefined();
  await expect(s.install("latest")).rejects.toMatchObject({ code: errorCode.conflict });
  expect(s.create).toHaveBeenCalledTimes(3);
});

test("a terminal outlives the client, its exit outlives the host and the agent starts independently", async () => {
  const s = scene();
  expect(await s.read()).toBeNull();
  s.start();
  s.start();
  s.clock.advance(120);
  s.agent("running");
  s.clock.advance(8);
  const running = await s.read();
  expect(running.steps).toContainEqual({ kind: "agent", state: "running", elapsedMs: 8 });
  expect(running.steps).toContainEqual({ kind: "setup", state: "running", elapsedMs: 128 });
  expect(running.steps).toContainEqual({ kind: "checkout", state: "succeeded", elapsedMs: 47 });
  s.restart();
  const recovered = await s.read();
  expect(recovered).toMatchObject({ state: "running", terminal: "term-1" });
  expect(recovered.steps.at(-1)).toMatchObject({
    state: "failed",
    reason: expect.stringMatching(/restarted/),
  });
  s.agent("running");
  s.exit("term-1", 0);
  const finished = await s.read();
  expect(finished).toMatchObject({ state: "succeeded", exitCode: 0, ended: s.clock.now() - 10 });
  expect(finished.steps).toContainEqual({ kind: "setup", state: "succeeded", elapsedMs: 118 });
  s.clock.advance(72);
  s.agent("succeeded");
  s.agent("running");
  expect((await s.read()).steps).toContainEqual({
    kind: "agent",
    state: "succeeded",
    elapsedMs: 72,
  });
  s.all.clear();
  s.restart();
  expect(await s.read()).toMatchObject({ state: "succeeded", attempt: running.attempt });
  expect((await s.read()).terminal).toBeUndefined();
  expect(s.create).toHaveBeenCalledTimes(1);
  await expect(s.retry(running.attempt)).rejects.toMatchObject({ code: errorCode.conflict });
});

test("interrupted setup never reruns on its own, cannot retry on a missing tree and retains every attempt", async () => {
  const s = scene();
  s.start();
  s.agent("succeeded");
  const first = await s.read();
  s.all.clear();
  s.restart();
  expect(await s.read()).toMatchObject({
    state: "failed",
    reason: expect.stringMatching(/interrupted/),
  });
  expect(s.create).toHaveBeenCalledTimes(1);
  s.conditions.available = false;
  await expect(s.retry(first.attempt)).rejects.toMatchObject({ code: errorCode.worktreeMissing });
  s.conditions.available = true;
  s.conditions.command = undefined;
  await expect(s.retry(first.attempt)).rejects.toMatchObject({ code: errorCode.notAllowed });
  s.conditions.command = { name: "Prepare", line: "make prepare" };
  const retry = s.retry(first.attempt);
  await expect(s.retry(first.attempt)).rejects.toMatchObject({ code: errorCode.conflict });
  const second = (await retry).setup!;
  expect(second.command).toEqual(s.conditions.command);
  expect(second.attempt).not.toBe(first.attempt);
  await expect(s.cancel(first.attempt)).rejects.toMatchObject({ code: errorCode.conflict });
  s.exit("term-2", 3);
  expect(await s.read()).toMatchObject({ state: "failed", exitCode: 3 });
  await s.retry(second.attempt);
  const third = await s.read();
  await s.cancel(third.attempt);
  expect(s.close).toHaveBeenCalledWith("term-3");
  expect(await s.read()).toMatchObject({ state: "cancelled" });
  expect(s.history()).toHaveLength(3);
  expect(String(s.history()[0]!.snapshot)).toContain(first.attempt);
  expect(String(s.history()[1]!.snapshot)).toContain('"exitCode":3');
});

test("cancellation warns about background services even after reconnecting", async () => {
  const s = scene();
  s.start();
  s.agent("succeeded");
  const { attempt } = await s.read();
  const { setup } = await s.cancel(attempt);
  expect(setup).toMatchObject({
    attempt,
    state: "cancelled",
    reason:
      "Setup was stopped. A service the command deliberately moved to the background may still be running.",
  });
  s.restart();
  expect(await s.read()).toEqual(setup);
  expect(s.create).toHaveBeenCalledOnce();
});

test("cancel stops a detached setup child before retry and leaves other terminals alone", async () => {
  const s = scene(randomUUID());
  s.start();
  const running = await s.read();
  async function detached(terminal: string) {
    const child = spawn("sleep", ["30"], {
      detached: true,
      stdio: "ignore",
      env: { [terminalVariable]: terminal },
    });
    await once(child, "spawn");
    const exited = once(child, "exit");
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    });
    return child.pid!;
  }
  const pid = await detached(running.terminal!);
  const other = await detached(randomUUID());
  expect(isAlive(pid)).toBe(true);
  const cancelling = s.cancel(running.attempt);
  await expect(s.retry(running.attempt)).rejects.toMatchObject({ code: errorCode.conflict });
  expect((await cancelling).setup?.state).toBe("cancelled");
  expect(isAlive(pid)).toBe(false);
  await s.retry(running.attempt);
  expect(isAlive(other)).toBe(true);
  expect((await s.read()).state).toBe("running");
});

test.each(["terminal marker", "shell PID"])(
  "cancel tracks a detached service with an empty environment by its parent's %s",
  async (root) => {
    const s = scene(randomUUID());
    s.start();
    const running = await s.read();
    const folder = await temporaryFolder();
    const marked = root === "terminal marker";
    const trap = marked ? "" : 'trap "" TERM; ';
    const shell = spawn(
      "sh",
      ["-c", `setsid env -i sh -c '${trap}echo $$ > service; exec sleep 30' & wait`],
      {
        cwd: folder.path,
        detached: true,
        stdio: "ignore",
        env: marked ? { [terminalVariable]: running.terminal! } : {},
      },
    );
    const exited = once(shell, "exit");
    let service: number | undefined;
    onTestFinished(async () => {
      if (service && isAlive(service)) process.kill(service, "SIGKILL");
      if (shell.exitCode === null && shell.signalCode === null) shell.kill("SIGKILL");
      await exited;
      await folder.remove();
    });
    service = await vi.waitFor(() => {
      const pid = Number(readFileSync(join(folder.path, "service"), "utf8"));
      expect(readProcess(pid)?.group).toBe(pid);
      return pid;
    });
    if (!marked) s.setupShell.mockReturnValue({ pid: shell.pid!, ...readProcess(shell.pid!)! });
    s.close.mockImplementationOnce(async (id) => {
      s.all.delete(id);
      shell.kill("SIGHUP");
      await exited;
    });
    expect((await s.cancel(running.attempt)).setup?.state).toBe("cancelled");
    expect(isAlive(service)).toBe(false);
    await s.retry(running.attempt);
    expect((await s.read()).state).toBe("running");
  },
);

test("a restricted agent cannot run setup and a revoked role cannot slip through during launch", async () => {
  const blocked = scene();
  blocked.conditions.allowed = false;
  blocked.start(true, () => {
    blocked.conditions.allowed = true;
  });
  expect(await blocked.read()).toMatchObject({
    state: "skipped",
    reason: expect.stringMatching(/full access/),
  });
  expect(blocked.create).not.toHaveBeenCalled();
  const lowered = scene();
  lowered.start(true);
  lowered.conditions.allowed = false;
  await vi.waitFor(async () =>
    expect(await lowered.read()).toMatchObject({
      state: "skipped",
      reason: expect.stringMatching(/full access/),
    }),
  );
  expect(lowered.all.size).toBe(0);
  const s = scene();
  s.start(true);
  s.conditions.command = undefined;
  await vi.waitFor(async () =>
    expect(await s.read()).toMatchObject({
      state: "failed",
      reason: expect.stringMatching(/approval changed/),
    }),
  );
  expect(s.all.size).toBe(0);
});

test("approved setup and Retry resolve the current Windows shell and keep the source intact", async () => {
  const files = ["C:\\Git\\cmd\\git.exe", "C:\\Git\\bin\\bash.exe", "D:\\Tools\\pwsh.exe"];
  const s = scene(
    undefined,
    new Programs(true, {
      isFile: (file) => files.includes(file),
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    }),
  );
  const line = "./setup.sh 'two words 🐋'";
  s.conditions.command = { name: "Prepare", line };
  s.conditions.bash = true;
  s.start();
  const first = await s.read();
  expect(first.state).toBe("running");
  s.exit("term-1", 7);
  expect((await s.read()).state).toBe("failed");
  s.conditions.bash = false;
  await s.retry(first.attempt);
  await s.read();
  expect(s.launches).toEqual([
    { executable: files[1], args: ["-c", line] },
    {
      executable: files[2],
      args: [
        "-NoLogo",
        "-NoProfile",
        "-EncodedCommand",
        Buffer.from(line, "utf16le").toString("base64"),
      ],
    },
  ]);
});

test("a Windows script refusal survives Retry and a corrected, approved setup", async () => {
  const system = new Programs(true, {
    isFile: (file) => file === "D:\\Tools\\pwsh.exe",
    checkExecute: vi.fn(),
    readLauncher: vi.fn(),
  });
  const s = scene(undefined, system);
  const script = { name: "Prepare", line: "#!/bin/sh" };
  const reason =
    "Windows cannot run a script beginning with #! here. Enter a PowerShell command instead.";
  s.conditions.command = script;
  s.start();
  s.agent("succeeded");
  const failed = await s.read();
  expect(failed).toMatchObject({ command: script, state: "failed", reason });
  expect(failed.steps).toContainEqual(
    expect.objectContaining({ kind: "setup", state: "failed", reason }),
  );
  expect(failed.terminal).toBeUndefined();
  expect(failed.exitCode).toBeUndefined();
  await s.retry(failed.attempt);
  const retried = await s.read();
  expect(retried.attempt).not.toBe(failed.attempt);
  expect(retried).toMatchObject({ command: script, state: "failed", reason });
  expect(retried.terminal).toBeUndefined();
  expect(retried.exitCode).toBeUndefined();
  expect(s.all.size).toBe(0);

  s.conditions.command = undefined;
  await expect(s.retry(retried.attempt)).rejects.toMatchObject({ code: errorCode.notAllowed });
  const corrected = { name: "Prepare", line: "Write-Output 'ready'" };
  s.conditions.command = corrected;
  await s.retry(retried.attempt);
  const running = await s.read();
  expect(running).toMatchObject({ state: "running", command: corrected, terminal: "term-1" });
  expect(s.all.get("term-1")).toMatchObject({ folder: "/tree/app", cols: 100, rows: 28 });
  s.exit("term-1", 0);
  const done = await s.read();
  expect(done).toMatchObject({ state: "succeeded", exitCode: 0 });
  expect(s.history().map(({ snapshot }) => JSON.parse(String(snapshot)))).toEqual([
    failed,
    retried,
    done,
  ]);
});

test("a rejected launch can be retried and cancelled before the host is ready", async () => {
  const s = scene();
  s.create.mockRejectedValueOnce(new MethodError(errorCode.tooManyTerminals, "Close one first."));
  s.start();
  const failed = await s.read();
  expect(failed).toMatchObject({ state: "failed", reason: "Close one first." });
  const pending = holdLaunch();
  s.conditions.launch = pending.promise;
  const { setup } = await s.retry(failed.attempt);
  const cancel = s.cancel(setup!.attempt);
  await expect(s.cancel(setup!.attempt)).rejects.toMatchObject({ code: errorCode.conflict });
  pending.release();
  await expect(cancel).resolves.toMatchObject({ setup: { state: "cancelled" } });
  expect(s.all.size).toBe(0);
});

test("a restart during launch never repeats a command with an uncertain outcome", async () => {
  const s = scene();
  const host = holdLaunch();
  s.conditions.launch = host.promise;
  s.start();
  const first = await s.read();
  expect(first.state).toBe("running");
  expect(first.terminal).toBeUndefined();
  s.restart();
  const interrupted = await s.read();
  expect(interrupted).toMatchObject({
    attempt: first.attempt,
    state: "failed",
    reason: expect.stringMatching(/interrupted/),
  });
  host.release();
  await s.create.mock.results[0]?.value;
  expect(await s.read()).toEqual(interrupted);
  expect(s.create).toHaveBeenCalledTimes(1);
  expect(s.history()).toHaveLength(1);
});

test("another command in a replacement terminal cannot be adopted or cancelled", async () => {
  const s = scene();
  s.start();
  const first = await s.read();
  const terminal = s.all.get(first.terminal!)!;
  s.all.set(terminal.id, { ...terminal, command: { name: "Build", line: "make something-else" } });
  s.restart();
  const interrupted = await s.read();
  expect(interrupted).toMatchObject({
    attempt: first.attempt,
    state: "failed",
    reason: expect.stringMatching(/interrupted/),
  });
  expect(interrupted.terminal).toBeUndefined();
  await expect(s.cancel(first.attempt)).rejects.toMatchObject({ code: errorCode.conflict });
  expect(s.close).not.toHaveBeenCalled();
  expect(s.create).toHaveBeenCalledTimes(1);
});

test("a read detects a lost terminal even when the last host notification was missed", async () => {
  const s = scene();
  s.start();
  const running = await s.read();
  expect(running.terminal).toBe("term-1");
  s.all.clear();
  await vi.waitFor(async () =>
    expect(await s.read()).toMatchObject({
      state: "failed",
      reason: expect.stringMatching(/interrupted/),
    }),
  );
  expect((await s.read()).terminal).toBeUndefined();
  expect(s.create).toHaveBeenCalledTimes(1);
});
