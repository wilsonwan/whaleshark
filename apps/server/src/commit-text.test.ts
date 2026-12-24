import { mkdirSync } from "node:fs";
import { expect, test, vi } from "vite-plus/test";
import { write } from "./git-test-support.ts";
import type { Call } from "./methods.ts";
import { prepare } from "./pull-request-test-support.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { dataDir, folder, home, useSessionServers } from "./test-session-server.ts";
import { testAdapter } from "./test-sessions.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

async function setup(answer: string | null = '"Add the discount code."') {
  const { run, gh, env } = prepare();
  mkdirSync(dataDir, { recursive: true });
  const { adapter } = testAdapter();
  const texts: string[] = [];
  const answers = { next: answer };
  if (answer !== null)
    adapter.commitText = async ({ text }) => {
      texts.push(text);
      if (answers.next === null) throw new Error("private-failure");
      return answers.next;
    };
  const logs: string[] = [];
  const handlers = setupHandlers({
    db: memoryDatabase(),
    dataDir,
    home,
    adapters: [adapter],
    sessionClock: gh.clock,
    environment: async () => env,
    log: (line) => logs.push(line),
  });
  const call = {} as Call;
  const project = (await handlers["projects.add"]({ path: folder }, call)).project.id;
  const session = (await handlers["sessions.start"]({ agent: "test", project }, call)).session.id;
  await handlers["sessions.rename"]({ session, title: "Discounts for the shop" }, call);
  const writeMessage = (staged = false, paths?: string[]) =>
    handlers["git.writeMessage"]({ session, staged, paths }, call);
  return { run, texts, answers, logs, writeMessage };
}

const written = { message: "Add the discount code", generated: true };
const plain = { message: "Discounts for the shop", generated: false };

test("the text is one line, written from the changes and the style of earlier commits", async () => {
  const { run, texts, logs, writeMessage } = await setup();
  run("commit", "--allow-empty", "-m", "Teach the cart to count");
  write(folder, "a", "private-edit");
  write(folder, "new", "private-new");
  run("rm", "-q", "--cached", "b");
  expect(await writeMessage()).toEqual(written);
  expect(texts[0]).toMatch(/Commits\nTeach the cart to count\n/);
  expect(texts[0]).toContain("M a +1 -1");
  expect(texts[0]).toContain("+private-edit");
  expect(texts[0]).toContain("A new +1 -0");
  expect(logs.join("\n")).not.toMatch(/private-|discount/);
});

test("only what is staged is described when asked", async () => {
  const { run, texts, writeMessage } = await setup();
  write(folder, "a", "in the index");
  run("add", "a");
  write(folder, "b", "not in the index");
  write(folder, "new", "not known");
  await writeMessage(true);
  expect(texts[0]).toContain("in the index");
  expect(texts[0]).not.toMatch(/not in the index|not known/);
});

test("only the named files are described, staged or not", async () => {
  const { run, texts, writeMessage } = await setup();
  write(folder, "a", "in the index");
  run("add", "a");
  write(folder, "b", "left out");
  write(folder, "c", "edited");
  write(folder, "new", "not known");
  write(folder, "other", "left out");
  await writeMessage(false, ["a", "c", "new"]);
  for (const words of ["in the index", "edited", "not known"]) expect(texts[0]).toContain(words);
  expect(texts[0]).not.toMatch(/left out|other/);
});

test("a file that likely holds a secret is never read, new, named, staged or tracked", async () => {
  const { run, texts, writeMessage } = await setup();
  write(folder, ".env", "private-env");
  write(folder, "notes", "-----BEGIN PRIVATE KEY-----\nprivate-key\n");
  expect(await writeMessage()).toEqual({ message: "", generated: false });
  expect(await writeMessage(false, [".env"])).toEqual({ message: "", generated: false });
  expect(texts).toEqual([]);
  run("add", ".env", "notes");
  expect(await writeMessage(true)).toEqual(written);
  run("commit", "-m", "Keep them");
  write(folder, ".env", "private-later");
  expect(await writeMessage()).toEqual(written);
  expect(texts).toHaveLength(2);
  expect(texts[0]).toContain("A .env +1 -0 (likely holds a secret)");
  expect(texts[0]).toContain("A notes +2 -0 (likely holds a secret)");
  expect(texts[1]).toContain("M .env +1 -1 (likely holds a secret)");
  expect(texts.join("\n")).not.toMatch(/private-|BEGIN/);
});

test("the same changes ask the model once, also at the same time, and other changes ask again", async () => {
  const { texts, writeMessage } = await setup();
  write(folder, "a", "edited");
  expect(await Promise.all([writeMessage(), writeMessage()])).toEqual([written, written]);
  expect(await writeMessage()).toEqual(written);
  expect(texts).toHaveLength(1);
  write(folder, "a", "edited again");
  await writeMessage();
  expect(texts).toHaveLength(2);
});

test("a failed model gives the title of the session, and is asked again the next time", async () => {
  const { answers, writeMessage } = await setup();
  write(folder, "a", "edited");
  answers.next = null;
  expect(await writeMessage()).toEqual(plain);
  answers.next = "Fix it";
  expect(await writeMessage()).toEqual({ message: "Fix it", generated: true });
});

test("an agent that cannot write gives the title of the session", async () => {
  const { writeMessage } = await setup(null);
  write(folder, "a", "edited");
  expect(await writeMessage()).toEqual(plain);
});

test("without changes there is no text, and no model is asked", async () => {
  const { texts, writeMessage } = await setup();
  expect(await writeMessage()).toEqual({ message: "", generated: false });
  expect(texts).toEqual([]);
});
