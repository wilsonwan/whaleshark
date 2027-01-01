import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { encodeMessage, type LostFiles, type SessionPoint } from "@whaleshark/protocol";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { testApk } from "../builds/test-apk.ts";
import { SessionStore } from "../session-store.ts";
import { systemSessionClock, Timeline } from "../timeline.ts";
import { backgroundEndedText } from "../claude-code-stand-in-scripts.ts";
import { claudeCodeId } from "../claude-code.ts";
import {
  git,
  pathWith,
  testGitEnvironment,
  writeGitWrapper,
  type GitEnvironment,
} from "../git-test-support.ts";
import {
  connect,
  dataDir,
  entityData,
  folder as projectFolder,
  home,
  known,
  refusal,
  root,
  socketPath,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
  waitForEmptyQueue,
} from "../test-session-server.ts";
import { codexId } from "../codex.ts";
import { RawClient, type ProtocolClient } from "../test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

let folder: string;
let env: GitEnvironment;

function makeRepository() {
  folder = projectFolder;
  env = testGitEnvironment(root);
  git(env, folder, "init", "-q");
  write("app.ts", "one\n");
  git(env, folder, "add", "app.ts");
  git(env, folder, "commit", "-qm", "Start");
}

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

async function olderApp(
  method: "sessions.goBack" | "sessions.undoGoBack",
  params: { session: string; item?: string; confirmed?: string; keepFiles?: true },
) {
  const older = await RawClient.connect(socketPath);
  try {
    older.hello();
    older.write(encodeMessage({ type: "request", id: 1, method, params }));
    return await older.reply(1);
  } finally {
    older.socket.end();
  }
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

const kept = (dir = folder) =>
  git(env, dir, "for-each-ref", "--format=%(refname)", "refs/whaleshark/points")
    .split("\n")
    .filter(Boolean)
    .flatMap((ref) => git(env, dir, "ls-tree", "--name-only", ref).split("\n").filter(Boolean));

async function addProject(client: ProtocolClient) {
  const { project } = await client.client.call("projects.add", { path: folder });
  await client.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  return project.id;
}

async function begin(...messages: string[]) {
  const client = await connect();
  const session = await startSession(client, claudeCodeId, await addProject(client));
  for (const text of messages) await turnWithFiles(client, session, text);
  return { client, session, folder };
}

function copyRepository() {
  folder = join(root, randomUUID());
  cpSync(projectFolder, folder, { recursive: true });
}

function shareServer() {
  useSessionServers("all");
  beforeAll(async () => {
    makeRepository();
    await start("sessions", { GIT_CONFIG_NOSYSTEM: "1" });
  });
  beforeEach(copyRepository);
}

describe("going back on a fresh server", () => {
  useSessionServers();
  beforeEach(makeRepository);

  async function fresh(...messages: string[]) {
    const server = await start("sessions", { GIT_CONFIG_NOSYSTEM: "1" });
    return { server, ...(await begin(...messages)) };
  }

  test("a turn keeps committed command work separate from a pull and current status across restart", async () => {
    const { server, client, session } = await fresh();
    write("saved.ts", "original\n");
    write("open.ts", "original\n");
    git(env, folder, "add", "saved.ts", "open.ts");
    git(env, folder, "commit", "-qm", "Original files");
    const other = join(root, "upstream");
    git(env, folder, "clone", "-q", folder, other);
    writeFileSync(join(other, "first"), "upstream\n");
    writeFileSync(join(other, "second"), "also upstream\n");
    git(env, other, "add", ".");
    git(env, other, "commit", "-qm", "Incoming");
    write("prior", "mine\n");
    write(".git/hold", "");
    const ended = turn(client, session, "write app.ts one");
    await vi.waitFor(() => expect(kept()).toHaveLength(1), 20000);
    expect((await client.client.call("git.turnChanges", { session })).state).toBe("pending");
    git(env, folder, "pull", "--ff-only", other, "HEAD");
    write("command.ts", "line\n".repeat(60));
    write("saved.ts", "original\nsaved\n");
    git(env, folder, "add", "command.ts", "saved.ts");
    git(env, folder, "commit", "-qm", "Local");
    write("open.ts", "original\nopen\n");
    rmSync(file(".git/hold"));
    expect(await ended).toBe("done");
    await vi.waitFor(() => expect(kept()).toHaveLength(2), 20000);
    // The copy after the turn is taken without holding the turn back, so the list is pending first.
    const review = await vi.waitFor(async () => {
      const changes = await client.client.call("git.turnChanges", { session });
      expect(changes.state).toBe("ready");
      return changes;
    }, 20000);
    const seq = review.selected!;
    expect(review.files.map((f) => f.path)).toEqual(["command.ts", "open.ts", "saved.ts"]);
    async function totals(reader: ProtocolClient) {
      let added = 0,
        removed = 0;
      for (const { path } of review.files) {
        const diff = await reader.client.call("git.turnDiff", { session, turn: seq, path });
        added += diff.added!;
        removed += diff.removed!;
      }
      expect([added, removed]).toEqual([62, 0]);
    }
    await totals(client);
    await expect(
      client.client.call("git.turnDiff", { session, turn: seq, path: "prior" }),
    ).rejects.toThrow();
    const status = await client.client.call("git.status", { target: { session } });
    expect(status.repository?.entries.map((f) => f.path).sort()).toEqual(["open.ts", "prior"]);
    await turnWithFiles(client, session, "write app.ts two");
    await turnWithFiles(client, session, "write app.ts three");
    client.close();
    await stop(server);
    await start("sessions", { GIT_CONFIG_NOSYSTEM: "1" });
    const again = await connect();
    const reopened = await again.client.call("git.turnChanges", { session, turn: seq });
    expect(reopened.files).toEqual(review.files);
    expect(reopened.turns.map((t) => t.number)).toEqual([3, 2, 1]);
    await totals(again);
    await goBack(again, session, "write app.ts three", { keepFiles: true });
    const last = reopened.turns[0]!.turn;
    expect(
      (await again.client.call("git.turnChanges", { session, turn: last })).selected,
    ).toBeNull();
    await again.client.call("sessions.undoGoBack", { session });
    expect((await again.client.call("git.turnChanges", { session, turn: last })).state).toBe(
      "ready",
    );
  });

  test("a failed timeline commit restores files before the server exits", async () => {
    const text = "write app.ts two";
    const { server, client, session } = await fresh(text);
    const before = await words(client, session);
    const db = new DatabaseSync(join(dataDir, "server.db"));
    db.exec(
      "CREATE TRIGGER refuse BEFORE UPDATE OF went_back ON sessions WHEN NEW.went_back IS NOT NULL BEGIN SELECT RAISE(ABORT,'cannot save'); END",
    );
    db.close();
    await expect(goBack(client, session, text)).rejects.toThrow();
    expect((await server.exited).code).toBe(1);
    expect(read("app.ts")).toBe("two\n");
    await start("sessions");
    expect(await words(await connect(), session)).toEqual(before);
  });

  test.each([
    ["Go back", "write-tree"],
    ["Undo", "write-tree"],
    ["Go back", "diff-tree"],
  ])("%s rolls back when %s fails after checkout", async (action, command) => {
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in
        *" read-tree -m -u "*) if test -f .git/fail; then touch .git/restoring; fi ;;
        *" ${command} "*) if test -f .git/restoring; then echo "Disk full" >&2; exit 1; fi ;;
      esac`,
    );
    await start("sessions", { GIT_CONFIG_NOSYSTEM: "1", PATH: pathWith(env, bin) });
    const text = "write app.ts two";
    const { client, session } = await begin(text, "write new.txt three");
    if (action === "Undo") await goBack(client, session, text);
    const before = await words(client, session);
    const files = [read("app.ts"), read("new.txt")];
    write(".git/fail", "");
    const failed = await refusal(
      action === "Undo"
        ? client.client.call("sessions.undoGoBack", { session })
        : goBack(client, session, text),
    );
    expect(failed.message).toContain("Disk full");
    expect(await words(client, session)).toEqual(before);
    expect([read("app.ts"), read("new.txt")]).toEqual(files);
  });

  test("the points wait for the files of a turn that begins, but not for long", async () => {
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in
        *" write-tree "*) while test -f .git/slow; do touch .git/copying; sleep 0.05; done ;;
      esac`,
    );
    await start("sessions", { GIT_CONFIG_NOSYSTEM: "1", PATH: pathWith(env, bin) });
    const { client, session } = await begin("remember one");
    write(".git/slow", "");
    write(".git/hold", "");
    const ended = turn(client, session, "write app.ts two");
    await vi.waitFor(() => expect(existsSync(file(".git/copying"))).toBe(true), 10_000);
    const [, late] = await points(client, session);
    expect(late).toMatchObject({ edit: true, goBack: "conversation" });
    expect(late).not.toHaveProperty("filesStay");

    let answered = false;
    const asked = points(client, session).finally(() => (answered = true));
    await client.client.call("sessions.queue", { session });
    expect(answered).toBe(false);
    rmSync(file(".git/slow"));
    expect((await asked).map((point) => point.goBack)).toEqual(["files", "files"]);
    rmSync(file(".git/hold"));
    expect(await ended).toBe("done");
  });

  test("after restart, go back and undo leave expired files alone and cleanup retries offline repositories", async () => {
    const server = await start("sessions", { GIT_CONFIG_NOSYSTEM: "1" });
    copyRepository();
    const back = await begin("write app.ts two");
    const item = await message(back.client, back.session, "write app.ts two");
    back.client.close();
    copyRepository();
    const undo = await begin("write app.ts two");
    await goBack(undo.client, undo.session, "write app.ts two");
    undo.client.close();
    copyRepository();
    const offline = await begin("write app.ts two");
    offline.client.close();
    await stop(server);
    const db = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
    expect(
      db
        .prepare(
          "SELECT json_extract(went_back, '$.files.capturedAt') AS at FROM sessions WHERE id = ?",
        )
        .get(undo.session)?.at,
    ).toEqual(expect.any(Number));
    const old = Date.now() - 31 * 24 * 60 * 60_000;
    const expire = db.prepare("UPDATE turn_points SET at = ? WHERE session_id = ?");
    expire.run(old, back.session);
    expire.run(old, undo.session);
    expire.run(0, offline.session);
    db.prepare(
      "UPDATE sessions SET went_back = json_set(went_back, '$.files.capturedAt', ?) WHERE id = ?",
    ).run(old, undo.session);
    db.close();

    const gitDir = join(offline.folder, ".git");
    const away = join(offline.folder, "offline");
    renameSync(gitDir, away);
    const next = await start("sessions");
    const client = await connect();
    expect(await points(client, back.session)).toMatchObject([{ item, goBack: "conversation" }]);
    await vi.waitFor(() => expect(kept(back.folder)).toEqual([]), 10_000);
    await client.client.call("sessions.goBack", { session: back.session, item });
    expect(await timeline(client, back.session)).toEqual([]);
    expect(readFileSync(join(back.folder, "app.ts"), "utf8")).toBe("two\n");
    expect((await entityData(client, "session", undo.session)).wentBack).toEqual({ files: false });
    await client.client.call("sessions.undoGoBack", { session: undo.session });
    expect(await words(client, undo.session)).toContain("write app.ts two");
    expect(readFileSync(join(undo.folder, "app.ts"), "utf8")).toBe("one\n");
    await vi.waitFor(() => expect(kept(undo.folder)).toEqual([]), 10_000);
    client.close();
    await stop(next);
    renameSync(away, gitDir);
    await start("sessions");
    await vi.waitFor(() => expect(kept(offline.folder)).toEqual([]), 10_000);
  });

  test("can be undone after a restart, and twice as one", async () => {
    const { server, client, session } = await fresh(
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

  function addProofAndBuild(session: string) {
    const proof = randomUUID();
    const build = randomUUID();
    const video = Buffer.from("recorded video");
    const apk = testApk();
    const folder = join(dataDir, "proofs", session, proof);
    const builds = join(dataDir, "builds", session);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    mkdirSync(builds, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "video"), video);
    writeFileSync(join(folder, "picture"), "last frame");
    writeFileSync(join(builds, build + ".apk"), apk);
    const db = new DatabaseSync(join(dataDir, "server.db"));
    const store = new SessionStore(db);
    const history = new Timeline({
      sessionId: session,
      store,
      clock: systemSessionClock,
      seq: store.session(session)!.seq,
      save: (seq) => db.prepare("UPDATE sessions SET seq = ? WHERE id = ?").run(seq, session),
      fail: (error) => {
        throw error;
      },
    });
    history.commit(() => {
      history.addNow(
        proof,
        {
          kind: "proof",
          proof,
          title: "Pantry",
          advice: "Try it.",
          state: "ready",
          shows: {
            kind: "video",
            width: 576,
            height: 1280,
            size: video.length,
            duration: 4000,
            sentences: [],
          },
        },
        Date.now(),
      );
      history.addNow(
        build,
        {
          kind: "build",
          build,
          name: "Pantry",
          about: "Quick add",
          platform: "android",
          app: "com.example.pantry",
          size: apk.length,
          state: "ready",
        },
        Date.now(),
      );
    });
    db.close();

    return { session, proof, build, video, apk, folder, builds };
  }

  test("undo restores a video proof and a build after a restart and marks missing files gone", async () => {
    const server = await start("sessions", { GIT_CONFIG_NOSYSTEM: "1" });
    copyRepository();
    const present = await begin("remember one", "remember two");
    present.client.close();
    copyRepository();
    const missing = await begin("remember one", "remember two");
    missing.client.close();
    await stop(server);
    const ready = addProofAndBuild(present.session);
    const gone = addProofAndBuild(missing.session);
    const next = await start("sessions");
    const connected = await connect();
    for (const { session } of [ready, gone]) await goBack(connected, session, "remember two");
    connected.close();
    await stop(next);
    rmSync(gone.folder, { recursive: true });
    rmSync(join(gone.builds, gone.build + ".apk"));
    await start("sessions");
    const again = await connect();
    for (const { session, proof, build } of [ready, gone]) {
      await again.client.call("sessions.undoGoBack", { session });
      const state = session === gone.session ? "gone" : "ready";
      expect(known(await timeline(again, session))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ proof, state }),
          expect.objectContaining({ build, state }),
        ]),
      );
    }
    const { folder, builds, video, apk, build } = ready;
    expect(readFileSync(join(folder, "video"))).toEqual(video);
    expect(readFileSync(join(folder, "picture"), "utf8")).toBe("last frame");
    expect(readFileSync(join(builds, build + ".apk"))).toEqual(apk);
  });

  test.each([false, true])(
    "counts the full usage after going back to the first message (restart: %s)",
    async (restart) => {
      const { server, client: original, session } = await fresh("usage-10");
      await goBack(original, session, "usage-10");
      let client = original;
      if (restart) {
        await original.client.call("sessions.send", { session, text: "slow" });
        await vi.waitFor(async () => expect(await words(original, session)).toHaveLength(2), 10000);
        original.close();
        await stop(server);
        await start("sessions");
        client = await connect();
        expect(await turn(client, session, "recall")).toBe("done");
      }
      expect(await turn(client, session, "usage-15")).toBe("done");
      const db = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
      const rows = db
        .prepare("SELECT input, cost_micros FROM usage WHERE session_id = ? ORDER BY id")
        .all(session);
      db.close();
      expect(rows).toEqual([
        { input: 10, cost_micros: 10 },
        { input: 15, cost_micros: 15 },
      ]);
      const now = Date.now();
      const { totals } = await client.client.call("usage.report", {
        by: "session",
        since: now - 86400000,
        until: now + 86400000,
      });
      expect(totals).toMatchObject({ input: 25, reportedCostMicros: 25 });
    },
  );

  test.each([false, true])(
    "two approved Codex commands require confirmation (personal line after an edit tool: %s)",
    async (mixed) => {
      const text = mixed ? "shell-lines mixed" : "shell-lines 2";
      await start("codex", { GIT_CONFIG_NOSYSTEM: "1" });
      const client = await connect();
      const session = await startSession(client, codexId, undefined, "ask");
      const standIn = join(home, ".codex-stand-in");
      mkdirSync(standIn, { recursive: true });
      for (const step of [1, 2]) {
        const from = client.events.length;
        await client.client.call("sessions.send", {
          session,
          text: step === 1 ? "shell-lines 1" : text,
        });
        await vi.waitFor(() => expect(kept()).toHaveLength(step * 2 - 1), 20_000);
        writeFileSync(join(standIn, `step-${step}`), "");
        const [prompt] = await waitForOpenRequests(client, session);
        if (mixed && step === 2) {
          expect(read("notes.md")).toBe("edited\n");
          appendFileSync(file("notes.md"), "mine\n");
        }
        await client.client.call("sessions.answer", {
          session,
          request: prompt!.request,
          answer: { kind: "approval", choice: "allow-once" },
        });
        await waitForState(client, session, "done", from);
        await vi.waitFor(() => expect(kept()).toHaveLength(step * 2), 20_000);
      }
      const { item } = await pointOf(client, session, text);
      const lost = await goBack(client, session, text);
      expect(lost?.paths).toEqual(["notes.md"]);
      const contents = mixed ? "edited\nmine\ntwo\n" : "one\ntwo\n";
      expect(read("notes.md")).toBe(contents);
      expect(await olderApp("sessions.goBack", { session, item })).toMatchObject({
        result: { lost },
      });
      expect(
        await olderApp("sessions.goBack", { session, item, confirmed: lost!.token }),
      ).toMatchObject({ result: {} });
      expect(read("notes.md")).toBe("one\n");
      await client.client.call("sessions.undoGoBack", { session });
      expect(read("notes.md")).toBe(contents);
    },
  );

  test("a following client reloads and search loses words until undo brings them back", async () => {
    const { client, session } = await fresh("remember one", "remember walnut");
    const places = async (query: string) =>
      (await client.client.call("sessions.search", { query })).places.length;
    expect(await places("walnut")).toBeGreaterThan(0);
    const { epoch, seq } = await client.client.call("timeline.subscribe", { session });
    await goBack(client, session, "remember walnut");
    const gap = await client.waitForEvent(
      (event) => event.name === "timeline.changed" && event.data.items.length === 0,
    );
    expect(gap.data).toMatchObject({ previous: seq + 1, seq: seq + 2 });
    const later = await client.client.call("timeline.subscribe", {
      session,
      cursor: { epoch, seq },
    });
    expect(later).toMatchObject({ reset: true });
    expect(later.items).toHaveLength(2);
    expect(await places("walnut")).toBe(0);
    expect(await places("remember")).toBeGreaterThan(0);
    await client.client.call("sessions.undoGoBack", { session });
    expect(await places("walnut")).toBeGreaterThan(0);
  });

  test("a message that could not go out leaves undo as it was", async () => {
    const { client, session } = await fresh("remember one", "remember two");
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
});

describe("going back to a message", () => {
  shareServer();

  test("leaves files alone after 30 days without restarting", async () => {
    const { client, session } = await begin("write app.ts two");
    const item = await message(client, session, "write app.ts two");
    const db = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
    db.prepare("UPDATE turn_points SET at = ? WHERE session_id = ?").run(
      Date.now() - 31 * 24 * 60 * 60_000,
      session,
    );
    db.close();
    expect(await points(client, session)).toMatchObject([
      { item, goBack: "conversation", filesStay: "too-old" },
    ]);
    await client.client.call("sessions.goBack", { session, item });
    expect(await timeline(client, session)).toEqual([]);
    expect(read("app.ts")).toBe("two\n");
  });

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

  test("asks before losing a personal change after a declined edit", async () => {
    const { client, session } = await begin("write app.ts mine");
    const db = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
    db.prepare(`UPDATE timeline_items SET body = json_set(body, '$.status', 'declined')
      WHERE session_id = ? AND json_extract(body, '$.tool.kind') = 'edit'`).run(session);
    db.close();
    expect(await goBack(client, session, "write app.ts mine")).toMatchObject({ paths: ["app.ts"] });
    expect(read("app.ts")).toBe("mine\n");
  });

  test("asks again when the same file changes after confirmation was requested", async () => {
    const { client, session } = await begin("write app.ts two");
    write("app.ts", "mine\n");
    const lost = await goBack(client, session, "write app.ts two");
    write("app.ts", "newer\n");
    const again = await goBack(client, session, "write app.ts two", { confirmed: lost!.token });
    expect(again).toMatchObject({ paths: ["app.ts"] });
    expect(again?.token).not.toBe(lost!.token);
    expect(read("app.ts")).toBe("newer\n");
  });

  test("undo leaves a personal file that became visible again", async () => {
    write("out.log", "old\n");
    const { client, session } = await begin("remember one");
    write(".gitignore", "*.log\n");
    write("out.log", "mine\n");
    const lost = await goBack(client, session, "remember one");
    expect(lost?.paths).toEqual([".gitignore"]);
    await goBack(client, session, "remember one", { confirmed: lost!.token });
    expect(read("out.log")).toBe("mine\n");
    expect(await client.client.call("sessions.undoGoBack", { session })).toEqual({});
    expect(read("out.log")).toBe("mine\n");
    expect(read(".gitignore")).toBe("*.log\n");
  });

  test("undo preserves files revealed by each of two steps back", async () => {
    write("notes.txt", "personal\n");
    write("out.log", "old\n");
    const { client, session } = await begin("remember one", "remember two");
    write(".gitignore", "*.txt\n");
    const first = await goBack(client, session, "remember two");
    await goBack(client, session, "remember two", { confirmed: first!.token });
    write(".gitignore", "*.log\n");
    write("out.log", "mine\n");
    const second = await goBack(client, session, "remember one");
    await goBack(client, session, "remember one", { confirmed: second!.token });
    expect(read(".gitignore")).toBeUndefined();
    expect(await client.client.call("sessions.undoGoBack", { session })).toEqual({});
    expect([read("notes.txt"), read("out.log")]).toEqual(["personal\n", "mine\n"]);
  });

  test("undo releases its extra trees and keeps the turn snapshots", async () => {
    const { client, session } = await begin("write app.ts two");
    const original = kept();
    await goBack(client, session, "write app.ts two");
    expect(kept()).toEqual([...original, "now", "was"]);
    expect(await client.client.call("sessions.undoGoBack", { session })).toEqual({});
    await vi.waitFor(() => expect(kept()).toEqual(original), 10_000);
  });

  test.each(["switching agents", "sending another message"])(
    "a draft restored by going back keeps its attachment after %s",
    async (action) => {
      const { client, session } = await begin("remember one");
      const { attachment } = await client.client.upload({
        name: "sample.txt",
        bytes: Buffer.from("sample"),
      });
      const send = { session, text: "remember two", attachments: [attachment.id] };
      const from = client.events.length;
      await client.client.call("sessions.send", send);
      await waitForState(client, session, "done", from);
      await goBack(client, session, send.text);

      if (action === "switching agents")
        await client.client.call("sessions.switchAgent", { session, agent: "fake" });
      else expect(await turn(client, session, "remember three")).toBe("done");

      const before = client.events.length;
      await client.client.call("sessions.send", { ...send, again: true });
      await waitForState(client, session, "done", before);
    },
  );

  test("switching agents releases files from discarded turns", async () => {
    const { client, session } = await begin("write app.ts two");
    await goBack(client, session, "write app.ts two");
    await client.client.call("sessions.switchAgent", { session, agent: "fake" });
    await vi.waitFor(() => expect(kept()).toEqual([]), 10_000);
  });
});

describe("keeping changes to files", () => {
  shareServer();

  test("an older app can keep files before Undo would lose changes", async () => {
    const { client, session } = await begin("write app.ts two");
    const { item } = await pointOf(client, session, "write app.ts two");
    expect(await olderApp("sessions.goBack", { session, item })).toMatchObject({ result: {} });
    expect(read("app.ts")).toBe("one\n");
    write("app.ts", "mine\n");
    expect(await olderApp("sessions.undoGoBack", { session })).toMatchObject({
      result: { lost: { paths: ["app.ts"], token: expect.any(String) } },
    });
    expect(await olderApp("sessions.undoGoBack", { session, keepFiles: true })).toMatchObject({
      result: {},
    });
    expect(read("app.ts")).toBe("mine\n");
    expect(await words(client, session)).toContain("write app.ts two");
  });

  test.each([false, true])(
    "asks before losing an edit during an earlier command (later edit: %s)",
    async (later) => {
      const { client, session } = await begin();
      write(".git/hold", "");
      const text = "shell output.txt done";
      const ended = turn(client, session, text);
      await vi.waitFor(() => expect(kept()).toHaveLength(1), 20_000);
      write("app.ts", "mine\n");
      rmSync(file(".git/hold"));
      expect(await ended).toBe("done");
      await vi.waitFor(() => expect(kept()).toHaveLength(2), 20_000);
      if (later) {
        await turnWithFiles(client, session, "write app.ts agent");
        expect(await goBack(client, session, "write app.ts agent")).toBeUndefined();
        expect(read("app.ts")).toBe("mine\n");
      }
      expect(await goBack(client, session, text)).toMatchObject({
        paths: ["app.ts", "output.txt"],
        more: 0,
      });
      expect(read("app.ts")).toBe("mine\n");
    },
  );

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

  test("warns before losing another session's background write to a file both edited", async () => {
    const { client, session } = await begin();
    const { project } = await entityData(client, "session", session);
    const other = await startSession(client, claudeCodeId, project);
    write(".git/background", "");
    await turnWithFiles(client, other, "write-background");
    expect((await entityData(client, "session", other)).background).toHaveLength(1);

    write(".git/hold", "");
    write(".git/finish", "");
    const text = "write app.ts two";
    const ended = turn(client, session, text);
    await vi.waitFor(() => expect(kept()).toHaveLength(3), 20_000);
    rmSync(file(".git/hold"));
    await vi.waitFor(() => expect(read("app.ts")).toBe("two\n"), 10_000);
    rmSync(file(".git/background"));
    await vi.waitFor(() => expect(read("app.ts")).toBe("background\n"), 10_000);
    rmSync(file(".git/finish"));
    expect(await ended).toBe("done");
    await client.client.call("sessions.stop", { session: other });

    expect(await goBack(client, session, text)).toMatchObject({ paths: ["app.ts"], more: 0 });
    expect(read("app.ts")).toBe("background\n");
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
    const { item, filesStay } = await pointOf(client, session, "write app.ts two", "conversation");
    expect(filesStay).toBe("no-repository");
    await client.client.call("sessions.goBack", { session, item });
    expect(await timeline(client, session)).toEqual([]);
    expect(read("app.ts")).toBe("two\n");
  });
});

describe("editing and copying messages", () => {
  shareServer();

  test.each([true, false])(
    "editing keeps the surviving quote (remove first: %s)",
    async (remove) => {
      const { client, session } = await begin("remember one");
      const answer = known(await timeline(client, session)).find((item) => item.kind === "agent")!;
      const quotes = [{ item: answer.id, seq: answer.seq, start: 0, end: 5 }];
      const text = remove ? "> x\n\n> one\n\nWhy?" : "> one\n\nWhy?";
      const original = remove
        ? [
            { item: answer.id, seq: answer.seq, start: 0, end: 3 },
            { item: answer.id, seq: answer.seq, start: 5, end: 10 },
          ]
        : quotes;
      const from = client.events.length;
      await client.client.call("sessions.send", { session, text, quotes: original });
      await waitForState(client, session, "done", from);
      const replaces = await message(client, session, text);
      await client.client.call("sessions.send", { session, replaces, text: "> one\n\nWhen?" });
      expect(
        known(await timeline(client, session)).findLast((item) => item.kind === "user"),
      ).toMatchObject({ quotes });
    },
  );

  test("deleting a copy with a queued resend keeps the original upload", async () => {
    const { client, session } = await begin("remember one");
    const bytes = Buffer.from("shared");
    const { attachment } = await client.client.upload({ name: "sample.txt", bytes });
    const send = { session, text: "remember two", attachments: [attachment.id] };
    const from = client.events.length;
    await client.client.call("sessions.send", send);
    await client.waitForChange(
      () => {
        const seen = states(client, session, from);
        return seen.includes("working") && seen.at(-1) === "done" ? true : undefined;
      },
      30_000,
      () => `The turn with the upload did not finish: ${states(client, session, from).join(", ")}`,
    );
    const item = await message(client, session, send.text);
    const { session: copy } = await client.client.call("sessions.copy", { session, item });
    await client.client.call("sessions.send", { session: copy, text: "slow" });
    await client.client.call("sessions.send", {
      ...send,
      session: copy,
      again: true,
      delivery: "queue",
    });
    await client.client.call("sessions.stop", { session: copy });
    expect((await client.client.call("sessions.queue", { session: copy })).entries).toHaveLength(1);
    await client.client.call("sessions.archive", { session: copy, archived: true });
    await client.client.call("sessions.delete", { session: copy });
    expect(readFileSync(join(dataDir, "attachments", attachment.id, attachment.name))).toEqual(
      bytes,
    );
    const before = client.events.length;
    await client.client.call("sessions.send", { ...send, again: true });
    await waitForState(client, session, "done", before);
  });

  test("a replaced message leaves no uploaded file after its session is deleted", async () => {
    const { client, session } = await begin("remember one");
    const { attachment } = await client.client.upload({
      name: "example.txt",
      bytes: Buffer.from("sample"),
    });
    const path = join(dataDir, "attachments", attachment.id);
    const from = client.events.length;
    await client.client.call("sessions.send", {
      session,
      text: "remember two",
      attachments: [attachment.id],
    });
    await waitForState(client, session, "done", from);
    expect(existsSync(path)).toBe(true);
    const replaces = await message(client, session, "remember two");
    const before = client.events.length;
    await client.client.call("sessions.send", { session, text: "remember", replaces });
    await waitForState(client, session, "done", before);
    await client.client.call("sessions.archive", { session, archived: true });
    await client.client.call("sessions.delete", { session });
    expect(existsSync(path)).toBe(false);
  });

  test("a message replaced twice keeps the upload that goes with it", async () => {
    const { client, session } = await begin("remember one");
    const bytes = Buffer.from("sample");
    const { attachment } = await client.client.upload({ name: "example.txt", bytes });
    const send = async (text: string, replaced?: string) => {
      const from = client.events.length;
      await client.client.call("sessions.send", {
        session,
        text,
        attachments: [attachment.id],
        ...(replaced && { replaces: await message(client, session, replaced), again: true }),
      });
      await waitForState(client, session, "done", from);
    };
    await send("remember two");
    await send("remember three", "remember two");
    await send("remember four", "remember three");
    expect(readFileSync(join(dataDir, "attachments", attachment.id, attachment.name))).toEqual(
      bytes,
    );
    await client.client.call("sessions.archive", { session, archived: true });
    await client.client.call("sessions.delete", { session });
    expect(existsSync(join(dataDir, "attachments", attachment.id))).toBe(false);
  });

  test("a message sent in the place of an earlier one takes what came after it away", async () => {
    const { client, session } = await begin("remember one", "write app.ts two", "remember three");
    const replaces = await message(client, session, "write app.ts two");
    await client.client.call("sessions.send", { session, text: "remember", replaces });
    await vi.waitFor(async () => expect(await words(client, session)).toHaveLength(4), 10_000);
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
    expect(known(await timeline(client, session)).map(({ kind }) => kind)).toEqual([
      "user",
      "agent",
    ]);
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
    expect((await words(client, copy)).at(-1)).toBe(
      "I know: remember one | remember two | remember",
    );
    expect(await words(client, session)).toHaveLength(6);
  });

  test("a copy of a session in a worktree works in the same folder, which stays for it", async () => {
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

  test("a pending edit keeps a newer steer and its answer in the same turn", async () => {
    const client = await connect();
    const other = await connect();
    const session = await startSession(
      client,
      claudeCodeId,
      await addProject(client),
      "full-access",
    );
    await client.client.call("sessions.send", { session, text: "steer" });
    await vi.waitFor(
      async () =>
        expect(known(await timeline(client, session)).some((item) => item.kind === "tool")).toBe(
          true,
        ),
      30000,
    );
    const before = known(await timeline(client, session));
    const replaces = await message(client, session, "steer");
    const replaceThrough = Math.max(...before.map((item) => item.seq));
    await other.client.call("sessions.send", {
      session,
      text: "Also reply blue",
      delivery: "steer",
    });
    await waitForEmptyQueue(other, session);
    const after = await words(client, session);
    expect(after).toContain("Also reply blue");
    expect(
      await refusal(
        client.client.call("sessions.send", { session, replaces, replaceThrough, text: "instead" }),
      ),
    ).toMatchObject({ code: "not_allowed", message: expect.stringContaining("Send again") });
    expect(await words(client, session)).toEqual(after);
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

  test("removing the project lets go of the files that were kept", async () => {
    const { client, session } = await begin("write app.ts two");
    expect(kept()).toHaveLength(2);
    const { project } = await entityData(client, "session", session);
    await client.client.call("projects.remove", { id: project });
    await vi.waitFor(() => expect(kept()).toEqual([]), 10_000);
  });

  test("starting anew leaves earlier messages visible but only later ones can be changed", async () => {
    const { client, session } = await begin("remember one");
    await client.client.call("sessions.switchAgent", {
      session,
      agent: claudeCodeId,
      giveSummary: false,
    });
    expect(await points(client, session)).toEqual([]);
    expect(await turn(client, session, "remember two")).toBe("done");
    expect(await words(client, session)).toEqual([
      "remember one",
      "I know: remember one",
      "remember two",
      "I know: remember two",
    ]);
    await goBack(client, session, "remember two");
    expect(await turn(client, session, "remember three")).toBe("done");
    expect((await words(client, session)).at(-1)).toBe("I know: remember three");
  });

  test("a newer turn survives a pending edit until the person sends again", async () => {
    const { client, session } = await begin("remember one");
    const replaces = await message(client, session, "remember one");
    const position = async () =>
      Math.max(...known(await timeline(client, session)).map((item) => item.seq));
    const edit = { session, replaces, text: "remember better", replaceThrough: await position() };
    await turnWithFiles(await connect(), session, "remember two");
    const before = await words(client, session);
    expect(await refusal(client.client.call("sessions.send", edit))).toMatchObject({
      code: "not_allowed",
      message: expect.stringContaining("Send again"),
    });
    expect(await words(client, session)).toEqual(before);
    await client.client.call("sessions.send", { ...edit, replaceThrough: await position() });
    expect(await words(client, session)).not.toContain("remember two");
  });

  test("a pending edit leaves a newer turn running", async () => {
    const { client, session } = await begin("remember one");
    const original = known(await timeline(client, session)).find((item) => item.kind === "user")!;
    const other = await connect();
    await other.client.call("sessions.send", { session, text: "slow" });
    await waitForState(other, session, "working");
    expect(
      await refusal(
        client.client.call("sessions.send", {
          session,
          text: "remember better",
          replaces: original.id,
          replaceThrough: original.seq,
        }),
      ),
    ).toMatchObject({ code: "not_allowed" });
    expect((await entityData(other, "session", session)).state).toBe("working");
    await other.client.call("sessions.stop", { session });
  });

  test("Undo restores messages beyond the last item visible to an offline editor", async () => {
    const { client, session } = await begin("remember one", "remember two");
    const replaces = await message(client, session, "remember one");
    await goBack(client, session, "remember two", { keepFiles: true });
    const replaceThrough = Math.max(
      ...known(await timeline(client, session)).map((item) => item.seq),
    );
    const other = await connect();
    await other.client.call("sessions.undoGoBack", { session, keepFiles: true });
    const restored = await words(other, session);
    expect(restored).toContain("remember two");
    expect(
      await refusal(
        client.client.call("sessions.send", { session, replaces, replaceThrough, text: "instead" }),
      ),
    ).toMatchObject({ code: "not_allowed", message: expect.stringContaining("Send again") });
    expect(await words(other, session)).toEqual(restored);
  });
});
