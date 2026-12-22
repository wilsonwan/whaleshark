import { homedir, userInfo } from "node:os";
import { mkdirSync, realpathSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { temporaryFolder } from "../test-support.ts";
import { phoneGreeting } from "../attach.ts";
import { defaultDataDir } from "../paths.ts";
import { firstTools } from "../tools/first-tools.ts";
import { accountPhones } from "./account.ts";
import { GreetingReader } from "./greeting.ts";
import { pairCommand, phoneProgram } from "./program.ts";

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
