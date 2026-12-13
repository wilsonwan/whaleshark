import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { waitUntilGone } from "../test-session-server.ts";
import { CheckOutput, prefix, report, runCheck } from "./check.ts";

const clean = (text: string) => text;

function setup(script: string) {
  const cwd = mkdtempSync(join(tmpdir(), "check-"));
  const clock = new TestClock();
  const stop = new AbortController();
  const file = join(cwd, "check");
  writeFileSync(file, script);
  const shell = "/bin/sh";
  const options = {
    clock,
    signal: stop.signal,
    script: readFileSync(file, "utf8"),
    prepare: async () => ({ cwd, shell, env: { HOME: cwd, NODE: process.execPath } }),
    scrub: clean,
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

test("the deadline covers preparation and a late result cannot start a shell", async () => {
  const { clock, cwd, options } = setup("echo late > late");
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const check = runCheck({
    ...options,
    prepare: async () => {
      await ready;
      return options.prepare();
    },
  });
  clock.advance(60000);
  expect(await check).toMatchObject({ kind: "failed", checkMs: 60000 });
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(existsSync(join(cwd, "late"))).toBe(false);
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
      "go\n\nThe schedule's check script reported:\n" + fence + "text\n" + content + "\n" + fence,
    );
  }
});
