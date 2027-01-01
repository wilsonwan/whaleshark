import { Variables } from "./variables.ts";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentVariable, sessionsSendWithSecretsParamsSchema } from "@whaleshark/protocol";
import { expect, onTestFinished, test } from "vite-plus/test";
import { commandFor } from "./agent-commands.ts";
import { isCompactCommand } from "./claude-code-mapping.ts";
import { codexInput } from "./codex-input.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { MessageSecrets } from "./message-secrets.ts";
import { withPrivateFiles } from "./private-files.ts";
import { message, projectId, setup, tick } from "./sessions-test-support.ts";
import { TestClock } from "./test-sessions.ts";

const day = 86400000;
const value = "a made-up value 🐟";
const text = "Count 🔒TOKEN";
const secret = { name: "TOKEN", value };

test("temporary delivery requires an id and one to eight distinct single-line secrets", () => {
  const valid = { session: randomUUID(), key: randomUUID(), text, secrets: [secret] };
  expect(sessionsSendWithSecretsParamsSchema.safeParse(valid).success).toBe(true);
  for (const change of [
    { key: undefined },
    { text: value },
    { secrets: [] },
    { secrets: [secret, secret] },
    { secrets: [{ ...secret, value: "line\ntwo" }] },
    { delivery: "queue" },
    { secrets: Array.from({ length: 9 }, (_, i) => ({ ...secret, name: "N" + i })) },
  ]) {
    expect(sessionsSendWithSecretsParamsSchema.safeParse({ ...valid, ...change }).success).toBe(
      false,
    );
  }
});

function temporarySession(agent?: string) {
  const dataDir = mkdtempSync(join(tmpdir(), "message-secrets-"));
  const app = setup({ dataDir, agent, capabilities: { commands: true } });
  onTestFinished(async () => {
    await app.sessions.close();
    app.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const session = app.sessions.start({ project: projectId, agent: app.adapter.id }).session.id;
  return { ...app, session, root: join(dataDir, "message-secrets") };
}

async function sessionWithCommand(agent: string, name: string) {
  const app = temporarySession(agent);
  app.sessions.send({ session: app.session, text: "Check the build" });
  await tick();
  app.report({ type: "commands", commands: [{ name, description: null, hint: null }] });
  app.report({ type: "turn-ended", outcome: "done" });
  return app;
}

test.each([
  ["opencode", "review"],
  ["claudecode", "compact"],
])("temporary file instructions follow a reported %s command", async (agent, name) => {
  const { sessions, session, last } = await sessionWithCommand(agent, name);
  const words = "/" + name + " the build with 🔒TOKEN";
  sessions.send({ session, key: randomUUID(), text: words, secrets: [secret] });
  await tick();
  const { turns, messageStarts } = last();
  const prompt = turns[1]!;
  expect(prompt.startsWith(words + "\n\n")).toBe(true);
  expect(messageStarts[1]).toBe(0);
  expect(commandFor(prompt, sessions.commands({ session }).commands)?.name).toBe(name);
  if (name === "compact") expect(isCompactCommand(prompt)).toBe(true);
  expect(prompt).toContain("TOKEN = file ");
  expect(prompt).not.toContain(value);
});

test.each(["first", "second"])("Codex sees the skill on the %s turn", async (turn) => {
  const { sessions, session, last } =
    turn === "first" ? temporarySession("codex") : await sessionWithCommand("codex", "review");
  const words = "/review the build with 🔒TOKEN";
  sessions.send({ session, key: randomUUID(), text: words, secrets: [secret] });
  await tick();
  const { turns, messageStarts } = last();
  const prompt = turns.at(-1)!;
  const context = prompt.slice(0, messageStarts.at(-1));
  const body = prompt.slice(messageStarts.at(-1));
  expect(body).toBe(words);
  expect(context).toContain("TOKEN = file ");
  const path = "/skills/review/SKILL.md";
  const input = await codexInput(body, [], new Map([["review", path]]), undefined, context);
  expect(input).toEqual([
    { type: "text", text: context + "$review the build with 🔒TOKEN", text_elements: [] },
    { type: "skill", name: "review", path },
  ]);
});

test("resending a failed turn requires fresh temporary values but allows folder locks", async () => {
  const { sessions, session, failures, state, items, opened, root, last } = temporarySession();
  failures.open = new Error("Sign in first");
  const request = { session, key: randomUUID(), text, secrets: [secret] };
  sessions.send(request);
  await tick();
  expect(state(session)).toBe("error");
  const files = readdirSync(root);
  expect(files).toHaveLength(1);
  const before = items(session);
  delete failures.open;
  sessions.send(request);
  expect(() => sessions.send({ session, text, again: true, key: randomUUID() })).toThrow(
    "Add secret",
  );
  await tick();
  expect(opened).toHaveLength(0);
  expect(items(session)).toEqual(before);
  expect(readdirSync(root)).toEqual(files);
  sessions.send({ session, text: "Count 🔒$TOKEN", again: true });
  await tick();
  expect(last().turns).toEqual(["Count 🔒$TOKEN"]);
});

test.each([false, true])(
  "one private file expires after a day, with downtime %s",
  async (downtime) => {
    const dataDir = mkdtempSync(join(tmpdir(), "message-secrets-"));
    const first = setup({ dataDir });
    const { clock, db } = first;
    let current = first;
    try {
      const session = first.sessions.start({ project: projectId, agent: first.adapter.id }).session
        .id;
      const request = { session, key: randomUUID(), text, secrets: [secret] };
      first.sessions.send(request);
      first.sessions.send(request);
      expect(() => first.sessions.send({ ...request, key: randomUUID() })).toThrow(
        "idle connected session",
      );
      await tick();
      expect(first.last().turns).toHaveLength(1);
      const prompt = first.last().turns[0]!;
      expect(prompt).not.toContain(value);
      const root = join(dataDir, "message-secrets");
      const files = readdirSync(root);
      expect(files).toHaveLength(1);
      const path = join(root, files[0]!);
      expect(prompt).toContain("TOKEN = file " + JSON.stringify(path));
      expect(lstatSync(root).mode & 0o777).toBe(0o700);
      expect(lstatSync(path).mode & 0o777).toBe(0o600);
      expect(
        Number((await promisify(execFile)("wc", ["-c", path])).stdout.trim().split(/\s/)[0]),
      ).toBe(Buffer.byteLength(value));
      const echoed = (await promisify(execFile)("cat", [path])).stdout;
      first.report({ type: "item-added", key: "echo", content: message(echoed, false) });
      first.report({ type: "turn-ended", outcome: "done" });
      expect(JSON.stringify([first.items(session), first.logs, first.raw])).not.toContain(value);
      expect(JSON.stringify(first.items(session))).toContain("[secret]");
      await first.sessions.close();
      clock.advance(downtime ? day + 1 : day - 1);
      current = setup({ dataDir, clock, db });
      current.sessions.send(request);
      await tick();
      expect(current.opened).toHaveLength(0);
      if (!downtime) {
        expect(readdirSync(root)).toEqual(files);
        expect(current.sessions.scrubCheck(session, value)).toBe("[secret]");
        clock.advance(1);
      }
      expect(readdirSync(root)).toEqual([]);
      expect(JSON.stringify(current.items(session))).toContain(text);
    } finally {
      await current.sessions.close();
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  },
);

test("temporary files use the verified Windows data folder without a numeric user ID", () => {
  const path = mkdtempSync(join(tmpdir(), "message-secrets-"));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  const identity = { kind: "windows", sid: "S-1-5-21-1001" } as const;
  const clock = new TestClock();
  const session = randomUUID();
  const open = () => new MessageSecrets(path, undefined, clock);
  const root = join(path, "message-secrets");
  withPrivateFiles({ path, identity }, () => {
    const store = open();
    store.give(session, [secret], new GivenSecrets());
    store.close();
    expect(readdirSync(root)).toHaveLength(1);
  });
  expect(() => withPrivateFiles({ path: join(path, "other"), identity }, open)).toThrow();
  withPrivateFiles({ path, identity }, () => {
    const store = open();
    const held = new GivenSecrets();
    store.recover(session, held);
    expect(held.scrub(value)).toBe("[secret]");
    clock.advance(day);
    expect(readdirSync(root)).toEqual([]);
    store.close();
  });
});

test("withdrawal and replacement keep private recoverable folder values out of subsequent runs", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "folder-values-"));
  const id = randomUUID();
  let rows: AgentVariable[] = [];
  const open = () =>
    new Variables({
      dataDir,
      uid: process.getuid!(),
      log: () => {},
      owners: {
        root: ["projects", "secrets"],
        retired: ["projects", "retired-secrets"],
        refusal: "Unavailable",
        isOwner: (folder) => id === folder,
        check: () => {},
        describe: () => "this folder",
        rows: () => rows,
        save: (_, next) => {
          rows = next;
        },
        all: () => [[id, rows] as const],
      },
    });
  try {
    const store = open();
    store.setSecret(id, "TOKEN", value);
    store.setSecret(id, "TOKEN", "new example");
    expect(store.values(id).env).toEqual({ TOKEN: "new example" });
    const first = store.retired(id)[0]!;
    expect(() => store.restore(id, first.id)).toThrow("Withdraw");
    store.setSecret(id, "TOKEN", null);
    store.prune();
    const reopened = open();
    expect(reopened.values(id).env).toEqual({});
    expect(reopened.retired(id)).toHaveLength(2);
    expect(JSON.stringify(reopened.retired(id))).not.toContain(value);
    reopened.restore(id, first.id);
    expect(reopened.values(id).env).toEqual({ TOKEN: value });
    expect(reopened.retired(id)).toHaveLength(1);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
