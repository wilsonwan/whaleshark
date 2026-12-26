import { spawn } from "node:child_process";
import { EventEmitter, getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { MemoryProcesses, TestClock } from "../test-sessions.ts";
import { waitUntilGone } from "../test-session-server.ts";
import { CheckOutput, prefix, report, runCheck } from "./check.ts";

vi.mock("node:child_process", async (importOriginal) => {
  const api = await importOriginal<typeof import("node:child_process")>();
  return { ...api, spawn: vi.fn(api.spawn) };
});

const clean = (text: string) => text;

function setup(script: string) {
  const cwd = mkdtempSync(join(tmpdir(), "check-"));
  const clock = new TestClock();
  const stop = new AbortController();
  const file = join(cwd, "check");
  writeFileSync(file, script);
  const shell = "/bin/sh";
  const options = {
    processes: new MemoryProcesses(),
    clock,
    signal: stop.signal,
    script: readFileSync(file, "utf8"),
    prepare: async () => ({ cwd, shell, env: { HOME: cwd, NODE: process.execPath } }),
    scrub: clean,
    log: () => {},
  };
  onTestFinished(() => {
    stop.abort();
    rmSync(cwd, { recursive: true, force: true });
  });
  return { clock, stop, options, cwd };
}

test.each(["stdout", "stderr"] as const)(
  "drains %s through the exact byte limit and stops on the next byte",
  async (stream) => {
    for (const size of [65536, 65537, 10 * 1024 * 1024]) {
      const { options, cwd } = setup('exec "$NODE" writer.ts');
      writeFileSync(join(cwd, "writer.ts"), `process.${stream}.write(Buffer.alloc(${size},97))`);
      const result = await runCheck(options);
      if (size === 65536)
        expect(result).toMatchObject({
          kind: "work",
          checkExit: 0,
          output: stream === "stdout" ? "a".repeat(16384) : "",
          outputCut: stream === "stdout",
        });
      else
        expect(result).toMatchObject({
          kind: "failed",
          reason: expect.stringContaining(stream + " exceeded 64 KiB"),
        });
    }
  },
);

test("split UTF-8, invalid bytes, scrubbing and cuts preserve whole characters", () => {
  const output = new CheckOutput();
  const whale = Buffer.from("🐋");
  output.append("stdout", Buffer.alloc(16380, 97));
  for (const byte of whale) output.append("stdout", Buffer.of(byte));
  expect(output.work(clean)).toEqual({ output: "a".repeat(16380) + "🐋", outputCut: false });
  output.append("stdout", Buffer.of(1));
  expect(output.work(clean).outputCut).toBe(true);
  expect(output.work((text) => text.replaceAll("a", "[secret]"))).toEqual({
    output: "[secret]".repeat(2048),
    outputCut: true,
  });
  expect(prefix("🐋".repeat(513), 2048)).toBe("🐋".repeat(512));
  expect(prefix("a".repeat(2047) + "🐋", 2048)).toBe("a".repeat(2047));
  const invalid = new CheckOutput();
  invalid.append("stdout", Buffer.alloc(16384, 255));
  expect(invalid.work(clean)).toEqual({ output: "�".repeat(5461), outputCut: true });
  invalid.append("stderr", Buffer.alloc(4096, 255));
  expect(invalid.diagnostic(clean)).toBe("�".repeat(1365));
  invalid.append("stderr", Buffer.alloc(5000, 128));
  expect(invalid.diagnostic(clean)).toBe("�".repeat(1365));
  const split = new CheckOutput();
  split.append("stdout", Buffer.concat([Buffer.alloc(16383, 97), whale]));
  expect(split.work(clean)).toEqual({ output: "a".repeat(16383), outputCut: true });
  split.append("stderr", Buffer.concat([whale, Buffer.alloc(4094, 97)]));
  expect(split.diagnostic(clean)).toBe("a".repeat(4094));
  split.append("stderr", Buffer.from("xyz"));
  expect(split.diagnostic(clean)).toBe("a".repeat(4093) + "xyz");
  expect(split.diagnostic((text) => text.replaceAll("a", "🐋"))).toBe("🐋".repeat(1023) + "xyz");
});

test("diagnostics keep the cause and the scrubbed end of stderr in 500 code points", async () => {
  const { options } = setup('printf "%05000dprivate" 0 >&2; exit 2');
  const result = await runCheck({ ...options, scrub: (text) => text.replace("private", "🐋") });
  expect(result).toMatchObject({
    kind: "failed",
    checkExit: 2,
    reason: "exit code 2: " + "0".repeat(486) + "🐋",
  });
});

test("stdout stops copying at 16 KiB and drops an incomplete character before scrubbing", () => {
  const output = new CheckOutput();
  output.append("stdout", Buffer.from("\uFEFF" + "a".repeat(16379) + "🐋"));
  const full = new CheckOutput();
  full.append("stdout", Buffer.from("a".repeat(16384) + "b"));
  expect(full.work((text) => text.replaceAll("a", "")).output).toBe("");
  const extra = Buffer.from("later");
  const copy = vi.spyOn(extra, "copy");
  output.append("stdout", extra);
  expect(copy).not.toHaveBeenCalled();
  copy.mockRestore();
  expect(output.work((text) => text.replaceAll("a", ""))).toEqual({
    output: "\uFEFF",
    outputCut: true,
  });
  expect(prefix("\uFEFFabc", 5)).toBe("\uFEFFab");
});

test("stderr retains exactly the bytes written up to the last 4 KiB", () => {
  const output = new CheckOutput();
  output.append("stderr", Buffer.from("short"));
  expect(output.diagnostic(clean)).toBe("short");
  const tail = "x" + "y".repeat(4095);
  output.append("stderr", Buffer.from("extra" + tail));
  expect(output.diagnostic(clean)).toBe(tail);
  output.append("stderr", Buffer.from("ab"));
  expect(output.diagnostic(clean)).toBe(tail.slice(2) + "ab");
});

test("diagnostics replace controls and trim both ends", async () => {
  const { options } = setup("printf '  left\\tright  \\n' >&2; exit 2");
  expect(await runCheck(options)).toMatchObject({ reason: "exit code 2: left right" });
});

test("a pre-aborted check does not prepare or invent an exit code", async () => {
  const { stop, options, clock } = setup("exit 1");
  stop.abort();
  const prepare = vi.fn(options.prepare);
  const result = await runCheck({ ...options, prepare });
  expect(prepare).not.toHaveBeenCalled();
  expect(result.kind).toBe("failed");
  expect(result.checkExit).toBeUndefined();
  expect(clock.pending).toBe(0);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test.each(["resolve", "reject"] as const)(
  "the deadline closes preparation once even on a late %s",
  async (settlement) => {
    const { clock, options } = setup("exit 0");
    const ready = deferred<Awaited<ReturnType<typeof options.prepare>>>();
    const clear = vi.spyOn(clock, "clearTimeout");
    const launch = vi
      .mocked(spawn)
      .mockReset()
      .mockImplementation(() => {
        throw new Error("late launch");
      });
    onTestFinished(() => {
      launch.mockReset();
    });
    const check = runCheck({ ...options, prepare: () => ready.promise });
    clock.advance(60000);
    expect(await check).toMatchObject({ kind: "failed", checkMs: 60000 });
    if (settlement === "resolve") ready.resolve(await options.prepare());
    else ready.reject(new Error("late rejection"));
    await ready.promise.catch(() => {});
    expect(launch).not.toHaveBeenCalled();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(getEventListeners(options.signal, "abort")).toHaveLength(0);
  },
);

function controlledChild() {
  const { options, clock } = setup("exit 0");
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const launched = deferred<void>();
  vi.mocked(spawn).mockImplementationOnce(() => {
    launched.resolve();
    return child as unknown as ReturnType<typeof spawn>;
  });
  const check = runCheck(options);
  return { child, launched: launched.promise, check, clock, signal: options.signal };
}

test.each([
  ["stdout", 0],
  ["stderr", 1],
] as const)(
  "a %s read error overrides exit %i before close and releases both pipes",
  async (stream, code) => {
    const { child, launched, check, clock, signal } = controlledChild();
    await launched;
    const clear = vi.spyOn(clock, "clearTimeout");
    const append = vi.spyOn(CheckOutput.prototype, "append");
    onTestFinished(() => {
      append.mockRestore();
    });
    child.emit("exit", code, null);
    child[stream].emit("error", new Error("read"));
    expect(await check).toMatchObject({
      kind: "failed",
      checkExit: code,
      reason: "could not read " + stream,
    });
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    child.stdout.emit("data", Buffer.from("late"));
    child.emit("close");
    expect(append).not.toHaveBeenCalled();
    expect(clear).toHaveBeenCalledTimes(1);
  },
);

test("a backwards clock cannot make a negative duration", async () => {
  const { child, launched, check, clock } = controlledChild();
  await launched;
  clock.jump(-1);
  child.emit("exit", 0, null);
  child.emit("close");
  expect(await check).toMatchObject({ kind: "work", checkMs: 0 });
});

test.each(["deadline", "shutdown", "background"])(
  "%s kills the owned group even with both pipes open",
  async (kind) => {
    const { clock, cwd, options, stop } = setup(
      kind === "background"
        ? '"$NODE" child.ts & echo $! > pid; exit 0'
        : 'echo $$ > pid; exec "$NODE" child.ts',
    );
    writeFileSync(join(cwd, "child.ts"), "setInterval(()=>{},60000)");
    const check = runCheck(options);
    const pid = await vi.waitFor(() => {
      const value = Number(readFileSync(join(cwd, "pid"), "utf8"));
      expect(value).toBeGreaterThan(1);
      return value;
    });
    if (kind !== "background") expect(options.processes.pids.has(pid)).toBe(true);
    if (kind === "deadline") {
      clock.advance(59999);
      expect(clock.pending).toBe(1);
      clock.advance(1);
      expect(await check).toMatchObject({
        kind: "failed",
        checkMs: 60000,
        reason: expect.stringContaining("timed out"),
      });
    } else if (kind === "shutdown") {
      stop.abort();
      expect(await check).toMatchObject({ kind: "failed" });
    } else expect(await check).toMatchObject({ kind: "work", checkExit: 0 });
    await waitUntilGone(pid);
    expect(options.processes.pids.size).toBe(0);
    expect(clock.pending).toBe(0);
  },
);

test("signals and both forms of spawn failure have bounded causes", async () => {
  const { options, cwd } = setup("kill -TERM $$");
  expect(await runCheck(options)).toMatchObject({
    kind: "failed",
    checkExit: "SIGTERM",
    reason: "signal SIGTERM",
  });
  for (const shell of [join(cwd, "absent"), "\0"]) {
    expect(
      await runCheck({
        ...options,
        prepare: async () => ({ ...(await options.prepare()), shell }),
      }),
    ).toMatchObject({ kind: "failed", reason: "the check shell could not start" });
  }
});

test("the fence is longer than any sequence in the report", () => {
  for (const size of [0, 2, 3, 16384]) {
    const content = "`".repeat(size);
    const fence = "`".repeat(Math.max(3, size + 1));
    expect(report("go", content)).toBe(
      "go\n\nThe automation's check script reported:\n" + fence + "text\n" + content + "\n" + fence,
    );
  }
});

test("the report uses a bare fence if the label would be replaced and refuses an unusable fence", () => {
  const scrub = (text: string) => text.replaceAll("text", "[secret]");
  expect(report("go", "work", scrub)).toMatch(/\n```\nwork\n```$/);
  expect(() => report("go", "work", (text) => text.replaceAll("```", "[secret]"))).toThrow(
    "cannot be fenced",
  );
});

test("a check cannot act when its group cannot be recorded", async () => {
  const { options, cwd } = setup("echo ran > ran");
  let group = 0;
  vi.spyOn(options.processes, "add").mockImplementation((pid) => {
    group = pid;
    throw new Error("no space");
  });
  expect(await runCheck(options)).toMatchObject({ kind: "failed" });
  expect(group).toBeGreaterThan(1);
  await waitUntilGone(group);
  expect(existsSync(join(cwd, "ran"))).toBe(false);
});

test("a worker in a new session cannot hold the check open after its shell exits", async () => {
  const { options, cwd } = setup(
    "setsid sh -c 'echo $$ > worker; exec sleep 10' & until [ -s worker ]; do sleep 0.01; done",
  );
  const result = runCheck(options);
  const pid = await vi.waitFor(() => {
    const worker = Number(readFileSync(join(cwd, "worker"), "utf8"));
    expect(worker).toBeGreaterThan(1);
    return worker;
  });
  await waitUntilGone(pid, 2000);
  expect(await result).toMatchObject({ kind: "work", checkExit: 0 });
  expect(options.processes.pids.size).toBe(0);
});
