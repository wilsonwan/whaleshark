import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { temporaryFolder } from "../test-support.ts";
import { phoneGreeting } from "../attach.ts";
import { defaultDataDir } from "../paths.ts";
import { firstTools } from "../tools/first-tools.ts";
import { accountPhones } from "./account.ts";
import { GreetingReader } from "./greeting.ts";
import { hubTakeCommand, maxHubPrograms, pairCommand, phoneProgram } from "./program.ts";

const id = "a".repeat(32);

test("a path with a space stays one word, and a path the line cannot hold is refused", () => {
  const program = { node: "/my apps/node", entry: "/m.js", dataDir: "/my data" };
  expect(pairCommand(program, id)).toBe(
    `sh -c 'exec /my\\ apps/node /m.js pair ${id} --data-dir /my\\ data'`,
  );
  for (const node of [`/a"b`, "/a'b", "/a\nb", "/a$b", "/a`b", "/a\\b", "/a;b"])
    expect(() => pairCommand({ ...program, node }, id)).toThrow(RangeError);
});

test("the default data folder is not named", async () => {
  const { path, remove } = await temporaryFolder();
  try {
    const home = realpathSync(path);
    const dataDir = defaultDataDir(home);
    mkdirSync(dataDir, { recursive: true });
    const context = { entry: "/x/main.ts", node: "/n", home, env: {} };
    expect(phoneProgram({ ...context, dataDir }).dataDir).toBeUndefined();
    expect(phoneProgram({ ...context, dataDir: "/elsewhere" }).dataDir).toBe("/elsewhere");
  } finally {
    await remove();
  }
});

test("phones are let in only under the account's own home folder", async () => {
  const { path, remove } = await temporaryFolder();
  const before = process.env.HOME;
  try {
    process.env.HOME = path;
    expect(homedir()).toBe(path);
    expect(accountPhones({ dataDir: "/d" })).toBeUndefined();
    process.env.HOME = userInfo().homedir;
    expect(accountPhones({ dataDir: "/d" })?.home).toBe(userInfo().homedir);
  } finally {
    if (before === undefined) delete process.env.HOME;
    else process.env.HOME = before;
    await remove();
  }
});

test("no tool of an agent has to do with phones", () => {
  for (const { name, title } of firstTools()) expect(`${name} ${title}`).not.toMatch(/phone|pair/i);
});

test("the greeting is taken off in pieces, and other bytes pass unchanged", () => {
  const bytes = Buffer.from(`${phoneGreeting(id)}hello`);
  for (let cut = 1; cut < bytes.length - 5; cut++) {
    const reader = new GreetingReader();
    expect(reader.push(bytes.subarray(0, cut))).toBeUndefined();
    expect(reader.push(bytes.subarray(cut))).toEqual({ phone: id, rest: Buffer.from("hello") });
  }
  for (const other of [
    "WHALESHARK/1\n",
    "WHX",
    `WHALESHARK-PHONE 1 ${"G".repeat(32)}\nrest`,
    `WHALESHARK-PHONE 1 ${id}x`,
  ])
    expect(new GreetingReader().push(Buffer.from(other))).toEqual({ rest: Buffer.from(other) });
});

/** Starts a command as an SSH server does: by a login shell, in a process group of its own. */
function runAsSsh(command: string, shell: string) {
  const child: ChildProcess = spawn(shell, ["-c", command], { detached: true, stdio: "pipe" });
  child.stdin?.on("error", () => {});
  const printed = new Promise<string>((resolve) =>
    child.stdout?.once("data", (chunk: Buffer) => resolve(chunk.toString().trim())),
  );
  const ended = new Promise<void>((resolve) => child.once("close", () => resolve()));
  return { child, printed, ended };
}

test.skipIf(process.platform !== "linux").each([
  ["linux", "/bin/sh"],
  ["linux", "/bin/bash"],
  ["darwin", "/bin/sh"],
] as const)(
  "a computer runs a few programs at once, counted as on %s under %s",
  { timeout: 60_000 },
  async (platform, shell) => {
    const { path, remove } = await temporaryFolder();
    const node = join(path, "my node");
    writeFileSync(node, "#!/bin/sh\necho started\nread -r _\n");
    chmodSync(node, 0o755);
    const [mine, other, third] = Array.from({ length: 3 }, () => randomBytes(16).toString("hex"));
    const program = { node, entry: "/m", dataDir: undefined };
    const run = (member: string) => runAsSsh(hubTakeCommand(program, member, platform), shell);
    const all: ReturnType<typeof run>[] = [];
    const next = async (member: string) => {
      const one = run(member);
      all.push(one);
      return { one, said: await one.printed };
    };
    const busy = "WHALESHARK-HUB 1 busy";
    try {
      const running = [];
      for (let at = 0; at < maxHubPrograms; at++) {
        const { one, said } = await next(mine!);
        expect(said).toBe("started");
        running.push(one);
      }
      expect((await next(mine!)).said).toBe(busy);
      expect((await next(other!)).said).toBe("started");

      process.kill(-running[0]!.child.pid!, "SIGKILL");
      await running[0]!.ended;
      expect((await next(mine!)).said).toBe("started");

      const many = await Promise.all(Array.from({ length: 30 }, () => next(mine!)));
      expect(many.map(({ said }) => said)).toEqual(many.map(() => busy));

      const together = await Promise.all(Array.from({ length: 30 }, () => next(third!)));
      const started = together.filter(({ said }) => said === "started").length;
      expect(started).toBeLessThanOrEqual(maxHubPrograms);
    } finally {
      for (const { child } of all) child.stdin?.end("\n");
      await Promise.all(all.map(({ ended }) => ended));
      await remove();
    }
  },
);

test("the line of a computer has no double quote, so that an earlier version knows it", () => {
  const program = { node: "/n", entry: "/m", dataDir: "/my data" };
  for (const platform of ["linux", "darwin"] as const)
    expect(hubTakeCommand(program, id, platform)).toMatch(
      new RegExp(`^sh -c '[^'"]* exec /n /m hub-take ${id} --data-dir /my\\\\ data'$`),
    );
});
