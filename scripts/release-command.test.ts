import { spawnSync } from "node:child_process";
import { expect, test, vi } from "vite-plus/test";
import { runCommand, type Runner } from "./release-command.ts";

/** Runs `script` with Node.js in the place of the command, under the same limits. */
const node =
  (script: string): Runner =>
  (_, args, options) =>
    spawnSync(process.execPath, ["-e", script, "--", ...args], options);

test("what a command wrote is given back", () => {
  expect(runCommand("gh", ["a"], 60_000, node("console.log(process.argv[1])"))).toBe("a\n");
});

test("each way to fail is told apart", () => {
  const fails = (script: string, timeout = 60_000) => {
    return expect(() => runCommand("gh", [], timeout, node(script)));
  };
  fails("setInterval(() => {}, 1000)", 500).toThrow("gh did not finish within 0.5 seconds.");
  fails("process.stdout.write('x'.repeat(2 ** 21))").toThrow("gh wrote more than 1 MiB of output.");
  fails("process.kill(process.pid, 'SIGTERM')").toThrow("gh was stopped before it finished.");
  fails("process.stdout.write(Buffer.from([255]))").toThrow("gh wrote output that is not UTF-8.");
  fails("process.exit(4)").toThrow(/^gh failed with exit code 4$/);
  expect(() =>
    runCommand("gh", [], 60_000, (_, args, options) =>
      spawnSync("/no/such/program", args, options),
    ),
  ).toThrow("Could not run gh.");
});

function wordsOf(stderr: string, args: string[] = []) {
  const failed = { status: 1, stdout: Buffer.from("secret output"), stderr: Buffer.from(stderr) };
  try {
    runCommand("gh", args, 60_000, () => failed);
  } catch (error) {
    return (error as Error).message.replace("gh failed with exit code 1: ", "");
  }
  return undefined;
}

test("the reason is short, on one line and without control characters", () => {
  expect(wordsOf("\n\u001b[31mHTTP 404\u0007: Not\u202e Found\r\n::warning::x\n")).toBe(
    "HTTP 404 : Not Found | ::warning::x",
  );
  expect(wordsOf("a\nb\nc\nd\ne\nf")).toBe("a | b | c | d | e");
  expect(wordsOf("x".repeat(5000))).toHaveLength(601);
});

test("no value of an argument or of the environment is in the reason", () => {
  vi.stubEnv("GH_TOKEN", "ghs_madeUpToken");
  vi.stubEnv("KEY", "first line of it\nsecond line of it");
  try {
    expect(
      wordsOf(
        "release not found: ghs_madeUpToken, /tmp/notes.md\nsecond line of it\nfirst line of it",
        ["release", "--notes-file=/tmp/notes.md", "/tmp/notes.md"],
      ),
    ).toBe("release not found: […], […] | […] | […]");
  } finally {
    vi.unstubAllEnvs();
  }
});
