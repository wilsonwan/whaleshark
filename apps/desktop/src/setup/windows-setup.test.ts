import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import { AskpassServer } from "../ssh/askpass-server";
import { sshCarrier, killRunningSsh } from "../ssh/carrier";
import { entry, fakeSpawn } from "../ssh/test-support";
import { deadlines, runRemote, type RemoteRun } from "./run";

const advance = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  killRunningSsh();
  vi.useRealTimers();
});
async function fixture(live: boolean, ready = true) {
  const { spawn, spawned } = fakeSpawn();
  const platform = platformFor("win32", { file: () => ready, listen: async () => {} });
  const prompts = new AskpassServer();
  await prompts.listen("", "", "C:/App/helper.exe", platform);
  prompts.attach({ show: vi.fn(), open: vi.fn() });
  const program = "D:\\Programs Here\\OpenSSH\\ssh.exe";
  const log = vi.fn();
  const openssh = vi.fn(async () => ({ ok: true as const, program }));
  const open = sshCarrier({
    env: { SSH_AUTH_SOCK: "agent" },
    entry: () => entry,
    spawn,
    platform,
    prompts,
    control: () => {
      throw new Error("unexpected control path");
    },
    launcher: () => {
      throw new Error("unexpected launcher");
    },
    openssh,
    log,
    hint: async () => undefined,
  });
  const events = { connected: vi.fn(), data: vi.fn(), closed: vi.fn(), failed: vi.fn() };
  const link = live ? open(events) : undefined;
  await advance();
  if (link) {
    const bytes = Buffer.from([0, 13, 10, 255]);
    const child = spawned[0]!.child;
    child.out("WHALESHARK-ATTACH 1 ok\n", bytes);
    expect(events.data).toHaveBeenLastCalledWith(bytes);
    link.write(bytes);
    expect(child.written).toEqual([bytes]);
  }
  const controller = new AbortController();
  const run = (changes: Partial<RemoteRun> = {}) =>
    open.setup((deps, connected) =>
      runRemote(deps, connected, {
        action: "probe",
        kind: "person",
        signal: controller.signal,
        progress: vi.fn(),
        script: "echo '/home/x y'",
        liveOnly: live,
        ...changes,
      }),
    );
  return { run, link, prompts, spawned, controller, events, log, program, openssh };
}

test.each([true, false])(
  "each Windows action uses its own process and token with live=%s",
  async (live) => {
    const { run, link, spawned, program, prompts, log } = await fixture(live);
    const tokens = new Set<string>();
    for (const action of Object.keys(deadlines) as (keyof typeof deadlines)[]) {
      const result = run({ action });
      await advance();
      const { command, args, options, child } = spawned.at(-1)!;
      expect(command).toBe(program);
      expect(args).toContain("NumberOfPasswordPrompts=3");
      expect(args).toContain("ControlMaster=no");
      expect(args).toContain("ControlPath=none");
      expect(args).not.toContain("ProxyCommand=false");
      expect(args.slice(-3)).toEqual(["--", entry.host, "sh -s"]);
      expect(options).toMatchObject({
        shell: false,
        detached: false,
        windowsHide: true,
        windowsVerbatimArguments: false,
        env: {
          SSH_AUTH_SOCK: "agent",
          SSH_ASKPASS: "C:/App/helper.exe",
          SSH_ASKPASS_REQUIRE: "force",
        },
      });
      const token = options.env!.WHALESHARK_ASKPASS_TOKEN!;
      expect(/^[a-f0-9]{64}$/.test(token)).toBe(true);
      expect(tokens.has(token)).toBe(false);
      tokens.add(token);
      expect(child.written).toEqual([
        Buffer.from(
          "printf 'WHALESHARK-SETUP\\n'\nprintf 'WHALESHARK-SETUP\\n' >&2\necho '/home/x y'\n",
        ),
      ]);
      child.out("WHALESHARK-SETUP\nresult\n");
      child.end(0);
      expect((await result).output.text).toBe("result\n");
    }
    expect(log).not.toHaveBeenCalled();
    link?.close();
    prompts.close();
  },
);

test.each(["cancel", "lost", "guard", "timeout", "page", "quit", "spawn"] as const)(
  "Windows serialises setup and handles %s",
  async (mode) => {
    const { run, spawned, controller, link, prompts, events } = await fixture(true);
    const initial = run().catch((error: unknown) => error);
    const guard = vi.fn(() => {
      if (mode === "guard") throw new Error("changed");
    });
    const next = run({ action: "install", guard }).catch((error: unknown) => error);
    await advance();
    expect(spawned).toHaveLength(2);
    const child = spawned[1]!.child;
    if (mode === "cancel") controller.abort();
    else if (mode === "page") prompts.attach();
    else if (mode === "quit") {
      controller.abort();
      killRunningSsh();
    } else if (mode === "timeout") await vi.advanceTimersByTimeAsync(20000);
    else if (mode === "spawn") child.emit("error", new Error("spawn"));
    else {
      if (mode === "lost") link!.close();
      child.out("WHALESHARK-SETUP\n");
      child.end(0);
    }
    await advance();
    if (mode === "timeout" || mode === "spawn") {
      expect(spawned).toHaveLength(3);
      spawned[2]!.child.end(255);
    } else expect(spawned).toHaveLength(2);
    if (mode === "lost" || mode === "guard") expect(await initial).toMatchObject({ code: 0 });
    else expect(await initial).toBeInstanceOf(Error);
    expect(await next).toBeInstanceOf(Error);
    child.end(0);
    expect(events.failed).not.toHaveBeenCalled();
    link!.close();
    expect(spawned[0]!.child.signals).toEqual(["SIGKILL"]);
    prompts.close();
  },
);
test("unavailable prompts leave the background link and probe usable", async () => {
  const { run, spawned, link } = await fixture(true, false);
  await expect(run()).rejects.toThrow("could not prepare the SSH prompts");
  const result = run({ kind: "background" });
  await advance();
  const last = spawned[1]!;
  expect(last.args).toContain("BatchMode=yes");
  expect(last.args).toContain("StrictHostKeyChecking=yes");
  expect(last.options.env?.SSH_ASKPASS).toBeUndefined();
  last.child.out("WHALESHARK-SETUP\n");
  last.child.end(0);
  expect((await result).code).toBe(0);
  link!.close();
});

test("a required link lost during discovery stops the install before spawn", async () => {
  const { run, link, spawned, openssh, program } = await fixture(true);
  let resume!: () => void;
  openssh.mockReturnValueOnce(
    new Promise((resolve) => {
      resume = () => resolve({ ok: true, program });
    }),
  );
  const pending = run({ action: "install" });
  await advance();
  link!.close();
  resume();
  await expect(pending).rejects.toThrow("no longer connected");
  expect(spawned).toHaveLength(1);
});

test("a link exit closes inherited pipes and reports the loss only once", async () => {
  const { spawned, events, link } = await fixture(true);
  const child = spawned[0]!.child;
  child.exitCode = 255;
  child.emit("exit", 255, null);
  expect(events.closed).not.toHaveBeenCalled();
  link!.write(Buffer.from("late"));
  expect(child.written).toHaveLength(1);
  const tail = Buffer.from([1, 2, 3, 4]);
  child.out(tail);
  expect(events.data).toHaveBeenLastCalledWith(tail);
  await vi.advanceTimersByTimeAsync(1999);
  expect(events.closed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(child.stdin.destroyed).toBe(true);
  expect(events.closed).toHaveBeenCalledOnce();
  child.emit("close", 255, null);
  child.emit("error", new Error());
  expect(events.closed).toHaveBeenCalledOnce();
  expect(events.failed).not.toHaveBeenCalled();
  expect(child.signals).toEqual([]);
});

test("a setup exit during a question still bounds the wait for inherited pipes", async () => {
  const { run, spawned } = await fixture(false);
  const pending = run();
  const result = expect(pending).rejects.toThrow("timed out");
  await advance();
  const child = spawned[0]!.child;
  child.err("https://login.tailscale.com/example\n");
  await vi.advanceTimersByTimeAsync(20000);
  expect(child.stdin.destroyed).toBe(false);
  child.exitCode = 255;
  child.emit("exit", 255, null);
  await vi.advanceTimersByTimeAsync(20000);
  await result;
  expect(child.stdin.destroyed).toBe(true);
  child.emit("close", 255, null);
  expect(child.signals).toEqual([]);
});

test("the next command waits for the stopped child to exit, not for its descendants", async () => {
  const { run, spawned } = await fixture(false);
  const stop = new AbortController();
  const first = run({ signal: stop.signal });
  const cancelled = expect(first).rejects.toThrow("cancelled");
  const next = run();
  await advance();
  const child = spawned[0]!.child;
  child.endsOn = [];
  stop.abort();
  await advance();
  expect(child.signals).toEqual(["SIGKILL"]);
  expect(child.stdin.destroyed).toBe(true);
  expect(spawned).toHaveLength(1);
  child.signalCode = "SIGKILL";
  child.emit("exit", null, "SIGKILL");
  await cancelled;
  await advance();
  expect(spawned).toHaveLength(2);
  child.emit("close", null, "SIGKILL");
  child.emit("error", new Error());
  spawned[1]!.child.out("WHALESHARK-SETUP\n");
  spawned[1]!.child.end(0);
  expect((await next).code).toBe(0);
  expect(child.signals).toEqual(["SIGKILL"]);
});

test("a disconnect during discovery stops the next person sign-in before launch", async () => {
  const { run, spawned, openssh, program } = await fixture(false);
  const disconnect = new AbortController();
  let release!: () => void;
  openssh.mockReturnValueOnce(
    new Promise((resolve) => {
      release = () => resolve({ ok: true, program });
    }),
  );
  const pending = run({ signInSignal: disconnect.signal });
  await advance();
  disconnect.abort();
  release();
  await expect(pending).rejects.toThrow("cancelled");
  expect(spawned).toHaveLength(0);
});

test("disconnect after the setup marker leaves the running command to report its result", async () => {
  const { run, spawned } = await fixture(false);
  const disconnect = new AbortController();
  const pending = run({ signInSignal: disconnect.signal, action: "install" });
  await advance();
  const child = spawned[0]!.child;
  child.out("WHALESHARK-SETUP\n");
  disconnect.abort();
  expect(child.signals).toEqual([]);
  child.end(0);
  expect((await pending).code).toBe(0);
});

test("disconnect from the first progress notification ends sign-in before sending a script", async () => {
  const { run, spawned } = await fixture(false);
  const disconnect = new AbortController();
  await expect(
    run({ signInSignal: disconnect.signal, progress: () => disconnect.abort() }),
  ).rejects.toThrow("cancelled");
  expect(spawned[0]!.child.written).toEqual([]);
});

test("a connected background check cannot assume a Check again button", async () => {
  const { run, spawned, link, prompts } = await fixture(true);
  const result = expect(run({ kind: "background" })).rejects.toThrow(
    /check was cut off.*host key\.$/,
  );
  await advance();
  spawned[1]!.child.err("Permission denied (password).");
  spawned[1]!.child.end(255);
  link!.close();
  prompts.close();
  await result;
});
