import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { LostFiles, SessionPoint } from "@whaleshark/protocol";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { backgroundEndedText } from "../claude-code-stand-in-scripts.ts";
import { claudeCodeId } from "../claude-code.ts";
import { git, testGitEnvironment, type GitEnvironment } from "../git-test-support.ts";
import {
  addProject,
  connect,
  entityData,
  folder,
  home,
  known,
  refusal,
  root,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForState,
} from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

useSessionServers();

let env: GitEnvironment;

beforeEach(() => {
  env = testGitEnvironment(root);
  git(env, folder, "init", "-q");
  write("app.ts", "one\n");
  git(env, folder, "add", "app.ts");
  git(env, folder, "commit", "-qm", "Start");
});

const file = (name: string) => join(folder, name);
const write = (name: string, text: string) => writeFileSync(file(name), text);
const read = (name: string) =>
  existsSync(file(name)) ? readFileSync(file(name), "utf8") : undefined;

async function words(client: ProtocolClient, session: string) {
  return known(await timeline(client, session)).flatMap((item) =>
    item.kind === "user" || item.kind === "agent" ? [item.text] : [],
  );
}

async function message(client: ProtocolClient, session: string, text: string) {
  const item = known(await timeline(client, session)).find(
    (one) => one.kind === "user" && one.text === text,
  );
  if (!item) throw new Error(`No message ${text}`);
  return item.id;
}

async function points(client: ProtocolClient, session: string) {
  return (await client.client.call("sessions.points", { session })).points;
}

/** Waits until the files of every ended turn are kept. */
async function pointOf(client: ProtocolClient, session: string, text: string, goBack = "files") {
  const item = await message(client, session, text);
  let found: SessionPoint | undefined;
  await vi.waitFor(async () => {
    found = (await points(client, session)).find((point) => point.item === item);
    expect(found?.goBack).toBe(goBack);
  }, 10_000);
  return found!;
}

async function goBack(
  client: ProtocolClient,
  session: string,
  text: string,
  more: { keepFiles?: true; confirmed?: string } = {},
): Promise<LostFiles | undefined> {
  const { item } = await pointOf(client, session, text);
  return (await client.client.call("sessions.goBack", { session, item, ...more })).lost;
}

/** Runs a turn whose agent writes only once the files are kept as they were before it. */
async function turnWithFiles(client: ProtocolClient, session: string, text: string) {
  const repository = existsSync(file(".git"));
  const keeps = async (some: number) => {
    if (repository) await vi.waitFor(() => expect(kept()).toHaveLength(some), 20_000);
  };
  const some = repository ? kept().length : 0;
  if (repository) write(".git/hold", "");
  const ended = turn(client, session, text);
  if (text.startsWith("write")) await keeps(some + 1);
  rmSync(file(".git/hold"), { force: true });
  expect(await ended).toBe("done");
  await keeps(some + 2);
}

async function begin(...messages: string[]) {
  const server = await start("sessions", { GIT_CONFIG_NOSYSTEM: "1" });
  const client = await connect();
  const session = await startSession(client, claudeCodeId);
  for (const text of messages) await turnWithFiles(client, session, text);
  return { server, client, session };
}

describe("going back to a message", () => {
  test("takes it and all after it out, with the files, and undo brings all of it back", async () => {
    const { client, session } = await begin(
      "remember one",
      "write app.ts two",
      "write new.txt three",
    );
    const all = await words(client, session);
    expect(await goBack(client, session, "write app.ts two")).toBeUndefined();
    expect(await words(client, session)).toEqual(["remember one", "I know: remember one"]);
    expect([read("app.ts"), read("new.txt")]).toEqual(["one\n", undefined]);
    expect((await entityData(client, "session", session)).wentBack).toEqual({ files: true });

    expect(await client.client.call("sessions.undoGoBack", { session })).toEqual({});
    expect(await words(client, session)).toEqual(all);
    expect([read("app.ts"), read("new.txt")]).toEqual(["two\n", "three\n"]);
    expect((await entityData(client, "session", session)).wentBack).toBeUndefined();

    await turn(client, session, "remember");
    expect((await words(client, session)).at(-1)).toBe(
      "I know: remember one | write app.ts two | write new.txt three | remember",
    );
  });

  test("goes on without what left, and then undo is over", async () => {
    const { client, session } = await begin("remember one", "remember two", "remember three");
    await goBack(client, session, "remember two");
    expect(await turn(client, session, "remember")).toBe("done");
    expect(await words(client, session)).toEqual([
      "remember one",
      "I know: remember one",
      "remember",
      "I know: remember one | remember",
    ]);
    expect(await refusal(client.client.call("sessions.undoGoBack", { session }))).toMatchObject({
      code: "not_allowed",
    });
    expect((await points(client, session)).map(({ edit, copy }) => [edit, copy])).toEqual([
      [true, true],
      [true, true],
    ]);
  });

  test("can be undone after a restart, and twice as one", async () => {
    const { server, client, session } = await begin(
      "remember one",
      "write app.ts two",
      "write app.ts three",
    );
    const all = await words(client, session);
    expect(await goBack(client, session, "write app.ts three")).toBeUndefined();
    expect(read("app.ts")).toBe("two\n");
    expect(await goBack(client, session, "write app.ts two")).toBeUndefined();
    expect(read("app.ts")).toBe("one\n");
    client.close();
    await stop(server);
    await start("sessions");
    const again = await connect();
    await again.client.call("sessions.undoGoBack", { session });
    expect(await words(again, session)).toEqual(all);
    expect(read("app.ts")).toBe("three\n");
  });

  test("does not take the agent's own changes for others', also after the files stayed", async () => {
    const { client, session } = await begin("write app.ts two", "write app.ts three", "remember");
    await goBack(client, session, "write app.ts three", { keepFiles: true });
    expect(await goBack(client, session, "write app.ts two")).toBeUndefined();
    expect(read("app.ts")).toBe("one\n");
    await client.client.call("sessions.undoGoBack", { session });
    expect(read("app.ts")).toBe("three\n");
  });

  test("to the first message starts a new conversation", async () => {
    const { client, session } = await begin("remember one", "remember two");
    await goBack(client, session, "remember one");
    expect(await timeline(client, session)).toEqual([]);
    expect((await entityData(client, "session", session)).state).toBe("idle");
    await turn(client, session, "remember");
    expect(await words(client, session)).toEqual(["remember", "I know: remember"]);
  });

  test("names the files that the person changed, and changes nothing before a yes", async () => {
    const { client, session } = await begin("write app.ts two");
    await pointOf(client, session, "write app.ts two");
    await vi.waitFor(() => expect(kept()).toHaveLength(2), 10_000);
    write("app.ts", "mine\n");
    write("other.txt", "mine too\n");
    const lost = await goBack(client, session, "write app.ts two");
    expect(lost).toMatchObject({ paths: ["app.ts", "other.txt"], more: 0 });
    expect(read("app.ts")).toBe("mine\n");
    expect(await words(client, session)).toHaveLength(2);

    expect(
      await goBack(client, session, "write app.ts two", { confirmed: lost!.token }),
    ).toBeUndefined();
    expect([read("app.ts"), read("other.txt")]).toEqual(["one\n", undefined]);
    await client.client.call("sessions.undoGoBack", { session });
    expect([read("app.ts"), read("other.txt")]).toEqual(["mine\n", "mine too\n"]);
  });

  test("can leave the files as they are, and tells the agent that they may be newer", async () => {
    const { client, session } = await begin("remember one", "write app.ts two");
    await goBack(client, session, "write app.ts two", { keepFiles: true });
    expect(read("app.ts")).toBe("two\n");
    expect((await entityData(client, "session", session)).wentBack).toEqual({ files: false });
    await turn(client, session, "remember");
    const seen = await words(client, session);
    expect(seen.at(-2)).toBe("remember");
    expect(seen.at(-1)).toMatch(/I know: remember one \| \[From Whaleshark, .*newer.*remember$/s);
  });

  test("stops a running turn first and keeps the queue waiting", async () => {
    const { client, session } = await begin("remember one", "remember two");
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForState(client, session, "working");
    await client.client.call("sessions.send", { session, text: "later", delivery: "queue" });
    await goBack(client, session, "remember two");
    expect((await entityData(client, "session", session)).state).toBe("done");
    const { entries } = await client.client.call("sessions.queue", { session });
    expect(entries.map(({ text }) => text)).toEqual(["later"]);
  });

  test("waits for another session that works in the folder", async () => {
    const { client, session } = await begin("write app.ts two");
    await pointOf(client, session, "write app.ts two");
    const { project } = await entityData(client, "session", session);
    const other = await startSession(client, claudeCodeId, project);
    await client.client.call("sessions.send", { session: other, text: "slow" });
    await waitForState(client, other, "working");
    const item = await message(client, session, "write app.ts two");
    await vi.waitFor(
      async () =>
        expect(
          await refusal(client.client.call("sessions.goBack", { session, item })),
        ).toMatchObject({
          code: "session_busy",
          message:
            "Another session is working in this folder. Wait until it is done, or stop it first.",
        }),
      10_000,
    );
    expect(read("app.ts")).toBe("two\n");
  });

  test("outside a repository takes only the conversation back", async () => {
    rmSync(join(folder, ".git"), { recursive: true });
    const { client, session } = await begin("write app.ts two");
    const { item } = await pointOf(client, session, "write app.ts two", "conversation");
    await client.client.call("sessions.goBack", { session, item });
    expect(await timeline(client, session)).toEqual([]);
    expect(read("app.ts")).toBe("two\n");
  });
});

const kept = () =>
  git(env, folder, "for-each-ref", "--format=%(refname)", "refs/whaleshark/points")
    .split("\n")
    .filter(Boolean)
    .flatMap((ref) => git(env, folder, "ls-tree", "--name-only", ref).split("\n").filter(Boolean));

test("a message sent in the place of an earlier one takes what came after it away", async () => {
  const { client, session } = await begin("remember one", "write app.ts two", "remember three");
  const replaces = await message(client, session, "write app.ts two");
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text: "remember", replaces });
  await client.waitForEvent(
    (event) =>
      event.name === "directory.changed" &&
      JSON.stringify(event.data).includes('"state":"done"') &&
      client.events.indexOf(event) >= from,
  );
  const seen = await words(client, session);
  expect(seen.slice(0, 3)).toEqual(["remember one", "I know: remember one", "remember"]);
  expect(seen[3]).toMatch(/^I know: remember one \| \[From Whaleshark/);
  expect(read("app.ts")).toBe("two\n");
});

test("the same message again, in the place of an earlier one, waits for the first and adds nothing", async () => {
  const { client, session } = await begin("remember one", "remember two");
  const replaces = await message(client, session, "remember two");
  const key = randomUUID();
  const send = () =>
    client.client.call("sessions.send", { session, text: "remember", key, replaces });
  await Promise.all([send(), send()]);
  await vi.waitFor(async () => expect(await words(client, session)).toHaveLength(4), 10_000);
  await send();
  expect((await words(client, session)).slice(0, 3)).toEqual([
    "remember one",
    "I know: remember one",
    "remember",
  ]);
  expect((await words(client, session))[3]).toMatch(/^I know: remember one \| /);
});

test("going back ends what the agent runs in the background", async () => {
  const { client, session } = await begin("remember one");
  await turn(client, session, "background-long");
  expect((await entityData(client, "session", session)).background).toHaveLength(1);
  const item = await message(client, session, "background-long");
  await client.client.call("sessions.goBack", { session, item, keepFiles: true });
  expect((await entityData(client, "session", session)).background).toBeUndefined();
  expect(known(await timeline(client, session)).map(({ kind }) => kind)).toEqual(["user", "agent"]);
});

test("a turn that the agent began by itself stays when a later message leaves", async () => {
  const { client, session } = await begin("remember one");
  await turn(client, session, "background");
  const own = async () =>
    known(await timeline(client, session)).some(
      (item) => item.kind === "notice" && item.startsTurn,
    );
  await vi.waitFor(
    async () => expect((await words(client, session)).at(-1)).toBe(backgroundEndedText),
    10_000,
  );
  await vi.waitFor(
    async () => expect((await entityData(client, "session", session)).state).toBe("done"),
    10_000,
  );
  const before = await words(client, session);
  await turn(client, session, "remember two");
  const item = await message(client, session, "remember two");
  await client.client.call("sessions.goBack", { session, item, keepFiles: true });
  expect(await words(client, session)).toEqual(before);
  expect(await own()).toBe(true);
  expect(await turn(client, session, "remember three")).toBe("done");
  expect((await words(client, session)).at(-1)).toContain("remember three");
});

test("a copy knows the conversation up to an answer and goes on alone", async () => {
  const { client, session } = await begin("remember one", "remember two", "remember three");
  const item = await message(client, session, "remember two");
  const { session: copy } = await client.client.call("sessions.copy", { session, item });
  const { title } = await entityData(client, "session", session);
  expect((await entityData(client, "session", copy)).title).toBe(`Copy of ${title}`);
  expect(await words(client, copy)).toHaveLength(4);
  await turn(client, copy, "remember");
  expect((await words(client, copy)).at(-1)).toBe("I know: remember one | remember two | remember");
  expect(await words(client, session)).toHaveLength(6);
});

test("a client that followed the conversation loads it anew", async () => {
  const { client, session } = await begin("remember one", "remember two");
  const { epoch, seq } = await client.client.call("timeline.subscribe", { session });
  await goBack(client, session, "remember two");
  const gap = await client.waitForEvent(
    (event) => event.name === "timeline.changed" && event.data.items.length === 0,
  );
  expect(gap.data).toMatchObject({ previous: seq + 1, seq: seq + 2 });
  const later = await client.client.call("timeline.subscribe", { session, cursor: { epoch, seq } });
  expect(later).toMatchObject({ reset: true });
  expect(later.items).toHaveLength(2);
});

test("words that left the conversation are not found until they come back", async () => {
  const { client, session } = await begin("remember one", "remember walnut");
  const places = async (query: string) =>
    (await client.client.call("sessions.search", { query })).places.length;
  expect(await places("walnut")).toBeGreaterThan(0);
  await goBack(client, session, "remember walnut");
  expect(await places("walnut")).toBe(0);
  expect(await places("remember")).toBeGreaterThan(0);
  await client.client.call("sessions.undoGoBack", { session });
  expect(await places("walnut")).toBeGreaterThan(0);
});

test("a message that could not go out leaves undo as it was", async () => {
  const { client, session } = await begin("remember one", "remember two");
  const all = await words(client, session);
  await goBack(client, session, "remember two");
  const records = join(home, ".claude-stand-in");
  const saved = readdirSync(records).map((name) => join(records, name));
  const contents = saved.map((path) => readFileSync(path));
  for (const path of saved) writeFileSync(path, "[]");
  expect(await turn(client, session, "remember three")).toBe("error");
  saved.forEach((path, index) => writeFileSync(path, contents[index]!));
  expect((await entityData(client, "session", session)).wentBack).toEqual({ files: true });
  await client.client.call("sessions.undoGoBack", { session });
  expect(await words(client, session)).toEqual(all);
  await turn(client, session, "remember");
  expect((await words(client, session)).at(-1)).toBe(
    "I know: remember one | remember two | remember",
  );
});

test("a session goes back only to messages that its agent now got", async () => {
  const { client, session } = await begin("remember one");
  await client.client.call("sessions.switchAgent", { session, agent: "fake" });
  expect(await points(client, session)).toEqual([]);
  await client.client.call("sessions.switchAgent", { session, agent: claudeCodeId });
  expect(await turn(client, session, "remember two")).toBe("done");
  const [point, ...more] = await points(client, session);
  expect(more).toEqual([]);
  expect(point!.item).toBe(await message(client, session, "remember two"));
});

test("a copy of a session in a worktree works in the same folder, which stays for it", async () => {
  await start("sessions", { GIT_CONFIG_NOSYSTEM: "1" });
  const client = await connect();
  const project = await addProject(client);
  const { session: made } = await client.client.call("sessions.start", {
    project,
    agent: claudeCodeId,
    worktree: { base: { kind: "current" }, branch: "topic" },
  });
  const session = made.id;
  await turn(client, session, "remember one");
  const item = await message(client, session, "remember one");
  const { session: copy } = await client.client.call("sessions.copy", { session, item });
  const place = await client.client.call("sessions.worktree", { session });
  expect(await client.client.call("sessions.worktree", { session: copy })).toMatchObject({
    folder: place.folder,
    branch: "topic",
  });
  expect(await turn(client, copy, "write in-copy.txt yes")).toBe("done");
  expect(existsSync(join(place.folder, "in-copy.txt"))).toBe(true);
  const { fingerprint } = await client.client.call("worktrees.check", { session: copy });
  expect(await client.client.call("worktrees.remove", { session: copy, fingerprint })).toEqual({
    removed: true,
  });
  for (const id of [session, copy])
    expect((await entityData(client, "session", id)).worktree).toEqual({
      branch: "topic",
      state: "removed",
    });
});

test("removing the project lets go of the files that were kept", async () => {
  const { client, session } = await begin("write app.ts two");
  expect(kept()).toHaveLength(2);
  const { project } = await entityData(client, "session", session);
  await client.client.call("projects.remove", { id: project });
  await vi.waitFor(() => expect(kept()).toEqual([]), 10_000);
});
