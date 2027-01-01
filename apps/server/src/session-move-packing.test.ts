import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  readlinkSync,
  statSync,
  truncateSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { testWave } from "./read-aloud/test-cloud-voice.ts";
import { AttachmentStore } from "./attachments/store.ts";
import { addMoveFamily, seedMoveSession, checkMoveFamily } from "./test-move-family.ts";
import { LinkStore } from "./link-store.ts";
import {
  permissionModeSchema,
  subagentWord,
  awaySessionId,
  timelineItemSchema,
} from "@whaleshark/protocol";
import * as disk from "./full-disk.ts";
import { gitRunner } from "./git-run.ts";
import {
  commitAll,
  git,
  initRepository,
  testGitEnvironment,
  write,
  type GitEnvironment,
} from "./git-test-support.ts";
import type { IncomingMove, MovePackingOptions } from "./session-move-pack.ts";
import { Programs } from "./program.ts";
import { undoCheckout } from "./session-move-checkout.ts";
import { testWorktreeFiles } from "./test-worktree-files.ts";
import { SessionMovePacking } from "./session-move-packing.ts";
import { session as published } from "./session-entity.ts";
import { SessionStore } from "./session-store.ts";
import { Sessions } from "./sessions.ts";
import { testAdapter } from "./test-sessions.ts";
import { setup, tick } from "./sessions-test-support.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "./test-connection.ts";
import { markFile } from "./worktree-presence.ts";
import { worktreeFolder } from "./worktrees.ts";
import { systemSessionClock } from "./timeline.ts";

let root: string;
let env: GitEnvironment;
let source: string;
let target: string;
let a: MovePackingOptions;
let b: MovePackingOptions;
let sender: SessionMovePacking;
let receiver: SessionMovePacking;
const session = "first";
const computer = randomUUID();

function machine(folder: string): MovePackingOptions {
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects(id,name,path) VALUES('p','Project',?)").run(folder);
  const dataDir = folder + "-data";
  mkdirSync(dataDir);
  return {
    db,
    dataDir,
    projectFolder: () => folder,
    worktreeFolder: () => folder + "-trees",
    git: gitRunner({ environment: () => Promise.resolve(env), clock: systemSessionClock }),
    now: () => Date.now(),
    choose: async (wanted) => wanted,
    agentName: (id) => "Name " + id,
    log: vi.fn(),
    live: () => ({
      question: false,
      turn: false,
      guestCanWrite: false,
      changing: false,
      terminals: 1,
      background: 0,
      previews: 0,
    }),
  };
}

beforeEach(() => {
  root = mkdtempSync(join(process.cwd(), ".move-test-"));
  env = testGitEnvironment(root);
  source = join(root, "source");
  target = join(root, "target");
  initRepository(env, source);
  write(source, "file", "first");
  write(source, ".gitignore", ".env\n");
  commitAll(env, source);
  git(env, root, "clone", "-q", source, target);
  a = machine(source);
  b = machine(target);
  sender = new SessionMovePacking(a);
  receiver = new SessionMovePacking(b);
  seedMoveSession(a.db, "p");
});

afterEach(() => {
  a.db.close();
  b.db.close();
  rmSync(root, { recursive: true, force: true });
});

function offer(bytes: number, code = true): IncomingMove {
  return {
    id: "ticket-id",
    refreshed: new Set(),
    name: "Laptop",
    computer,
    session,
    code,
    project: "p",
    chosen: { agent: "fake", mode: "full-access", model: null, thinkingLevel: null },
    ceiling: "auto",
    bytes,
  };
}

async function* pieces(data: Buffer, size = 7) {
  for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
}

test.each(["idle", "working"])(
  "a waiting watch report keeps its pull request when sent after a move while %s",
  async (state) => {
    new SessionStore(a.db).appendEntry(session, {
      id: "report",
      at: 2,
      text: "Checks passed",
      kind: "follow-up",
      watch: "42",
    });
    b.db.exec("UPDATE projects SET trust='trusted'");
    const next = setup({ db: b.db, agent: "fake" });
    const { id } = await roundTrip(false);
    next.sessions.publishMove(id);
    expect(next.sessions.queue({ session: id }).entries).toMatchObject([{ held: true }]);
    if (state === "working") {
      next.sessions.send({ session: id, text: "Continue" });
      await vi.waitFor(() => expect(next.opened).toHaveLength(1));
    }
    next.sessions.sendQueued({ session: id, entry: "report" });
    if (state === "working") next.report({ type: "message-taken", key: "report" });
    expect(next.items(id).at(-1)).toMatchObject({
      kind: "user",
      text: "Checks passed",
      automatic: "watch",
      automaticId: "42",
    });
    await next.sessions.close();
  },
);

test("moved scheduled messages keep their source without linking to a local automation", async () => {
  a.db.exec("UPDATE projects SET trust='trusted'");
  const agent = testAdapter("fake");
  let access!: () => unknown;
  setupHandlers({
    db: a.db,
    adapters: [agent.adapter],
    environment: async () => ({}),
    onTools: (tools) => {
      access = tools.sessions;
    },
  });
  const current = access();
  if (!(current instanceof Sessions)) throw new Error("No sessions");
  const schedules = current.schedules!;
  const { schedule } = await schedules.create(
    {
      name: "Review",
      enabled: true,
      trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
      target: { kind: "self", session },
      prompt: "Check the build",
    },
    { kind: "agent", session },
  );
  for (let n = 0; n < 3; n++) {
    schedules.runNow(schedule.id);
    await tick();
  }
  const stopping = current.stop({ session });
  agent.report({ type: "turn-ended", outcome: "interrupted" });
  await stopping;
  await current.close();
  b.db.exec("UPDATE projects SET trust='trusted'");
  const next = setup({ db: b.db, agent: "fake" });
  const { id } = await roundTrip(false);
  next.sessions.publishMove(id);
  await next.sessions.setMode({ session: id, mode: "full-access" });
  const { entries } = next.sessions.queue({ session: id });
  expect(entries).toMatchObject([{ held: true }, { held: true }]);
  next.sessions.sendQueued({ session: id, entry: entries[0]!.id });
  await vi.waitFor(() => expect(next.opened).toHaveLength(1));
  const entry = entries[1]!.id;
  next.sessions.sendQueued({ session: id, entry });
  expect(next.last().steers).toMatchObject([{ key: entry }]);
  next.report({ type: "message-taken", key: entry });
  const messages = next
    .items(id)
    .filter((item) => item.kind === "user" && item.automatic === "schedule");
  expect(messages).toHaveLength(3);
  for (const message of messages) {
    expect(message).toMatchObject({ from: { session: id } });
    expect(message).not.toHaveProperty("automaticId");
  }
  await next.sessions.close();
});

test("saved quick replies follow sent and queued messages once on each open", async () => {
  const stops: (() => Promise<void>)[] = [];
  new SessionStore(a.db).restoreEntry(
    session,
    { id: "next", revision: 1, at: 1, text: "Why?", kind: "held" },
    ["next"],
  );
  a.db.exec(`INSERT INTO quick_replies(session,message,text) VALUES
    ('first','msg','On it.'), ('first','next','To check.'), ('first','gone','Old reply')`);
  await expect(
    sender.pack(session, false, [], undefined, { familyDetails: true, quickReplies: false }),
  ).rejects.toThrow("Update the receiving computer");
  const packed = await sender.pack(session, false, []);
  const move = offer(packed.bytes, false);
  await receiver.receive(move, packed.stream);
  const id = await receiver.finish(move.id);
  const handlers = setupHandlers({ db: b.db, onStop: (stop) => stops.push(stop) });
  try {
    for (let open = 0; open < 2; open++) {
      const client = setupConnection({ handlers });
      client.hello(["quick-replies"]);
      client.request(1, "timeline.subscribe", { session: id });
      await tick();
      client.connection.closed();
      expect(
        client.sent.filter((e) => e.type === "event" && e.name === "quickReplies.changed"),
      ).toMatchObject([
        { data: { session: id, message: "msg", text: "On it.", complete: true } },
        { data: { session: id, message: "next", text: "To check.", complete: true } },
      ]);
    }
  } finally {
    for (const stop of stops) await stop();
  }
});

test("moves unpushed history, staged and unstaged versions and new files once without changing either checkout", async () => {
  const shared = git(env, source, "rev-parse", "HEAD").trim();
  write(source, "file", "committed");
  commitAll(env, source);
  write(source, "file", "staged");
  git(env, source, "add", "file");
  write(source, "file", "unstaged");
  write(source, "new/file", "untracked");
  write(source, ".env", "private");
  const before = readFileSync(join(source, ".git/index"));
  const head = git(env, source, "rev-parse", "HEAD");
  const hook = join(target, ".git/hooks/post-checkout");
  write(target, ".git/hooks/post-checkout", "#!/bin/sh\ntouch '" + join(root, "hook") + "'\n");
  chmodSync(hook, 0o755);
  expect(await sender.look(session)).toMatchObject({
    state: "ready",
    repository: { commits: 2, changed: 1, untracked: 1, ignored: 1 },
    stays: { terminals: 1 },
  });
  const have = await receiver.have("p");
  expect(have).toContain(shared);
  const packed = await sender.pack(session, true, have);
  const data = await buffer(packed.stream);
  expect(data.length).toBe(packed.bytes);
  expect(data.includes("private")).toBe(false);
  expect(data.includes(shared + " commit ")).toBe(false);
  expect(readFileSync(join(source, ".git/index"))).toEqual(before);
  expect(git(env, source, "rev-parse", "HEAD")).toBe(head);
  const move = offer(data.length);
  await receiver.receive(move, pieces(data));
  const store = new SessionStore(b.db);
  expect(store.sessions()).toHaveLength(0);
  expect(git(env, target, "branch", "--list", "main-2")).toBe("");
  const id = await receiver.finish(move.id);
  await receiver.receive(move, pieces(data));
  expect(await receiver.finish(move.id)).toBe(id);
  expect(store.sessions()).toHaveLength(1);
  const record = store.session(id)!;
  expect(record).toMatchObject({
    title: "Old title",
    reference: undefined,
    pendingHandover: 2,
    mode: "accept-edits",
    worktree: { branch: "main-2" },
  });
  expect(store.handover(id, 2, "fake")).toContain("Keep going");
  const folder = record.worktree!.folder;
  expect(git(env, folder, "rev-parse", "HEAD")).toBe(head);
  expect(git(env, folder, "show", ":file")).toBe("staged");
  expect(readFileSync(join(folder, "file"), "utf8")).toBe("unstaged");
  expect(readFileSync(join(folder, "new/file"), "utf8")).toBe("untracked");
  expect(existsSync(join(folder, ".env"))).toBe(false);
  expect(existsSync(join(root, "hook"))).toBe(false);
  expect(readFileSync(join(target, "file"), "utf8")).toBe("first");
});

test("without code uses the remote default and keeps no reference, usage or earlier point", async () => {
  a.db.exec(
    "INSERT INTO usage (session_id,project_id,agent,turn_seq,at,input,output,cache_read,cache_write) VALUES ('first','p','fake',1,1,10,20,0,0)",
  );
  git(env, target, "switch", "-c", "new");
  write(target, "file", "later");
  commitAll(env, target);
  const packed = await sender.pack(session, false, []);
  const move = offer(packed.bytes, false);
  move.ceiling = "ask";
  move.chosen = { agent: "another", model: "model", thinkingLevel: "high", mode: "auto" };
  await receiver.receive(move, packed.stream);
  const id = await receiver.finish(move.id);
  const store = new SessionStore(b.db);
  const record = store.session(id)!;
  expect(record).toMatchObject({
    agent: "another",
    model: "model",
    thinkingLevel: "high",
    mode: "ask",
    reference: undefined,
  });
  expect(store.handover(id, record.pendingHandover!, "another")).toContain("Keep going");
  expect(
    store.page(id).bodies.map((body) => timelineItemSchema.parse(JSON.parse(body))),
  ).toContainEqual(
    expect.objectContaining({
      kind: "agent-switch",
      from: { id: "fake", name: "Name fake" },
      to: { id: "another", name: "Name another" },
    }),
  );
  expect(record.wentBack).toBeUndefined();
  expect(readFileSync(join(record.worktree!.folder, "file"), "utf8")).toBe("first");
  expect(JSON.parse(store.page(id).bodies.at(-1)!)).toMatchObject({
    kind: "session-move",
    direction: "from",
    code: false,
  });
  expect(b.db.prepare("SELECT * FROM usage").all()).toHaveLength(0);
});

test.each(["submodule", "lfs", "pointer", "shallow", "merge", "rebase"])(
  "leaves the code behind for %s",
  async (kind) => {
    switch (kind) {
      case "submodule":
        git(
          env,
          source,
          "update-index",
          "--add",
          "--cacheinfo",
          "160000",
          git(env, source, "rev-parse", "HEAD").trim(),
          "module",
        );
        break;
      case "lfs":
        write(source, ".gitattributes", "*.dat filter=lfs diff=lfs merge=lfs -text");
        break;
      case "pointer":
        write(
          source,
          "large.bin",
          "version https://git-lfs.github.com/spec/v1\noid sha256:" +
            "a".repeat(64) +
            "\nsize 5000\n",
        );
        break;
      case "shallow":
        write(source, ".git/shallow", git(env, source, "rev-parse", "HEAD"));
        break;
      case "merge":
        write(source, ".git/MERGE_HEAD", git(env, source, "rev-parse", "HEAD"));
        break;
      case "rebase":
        mkdirSync(join(source, ".git/rebase-merge"));
        break;
    }
    expect(await sender.look(session)).toMatchObject({
      state: "ready",
      repository: { problem: expect.any(String) },
    });
    await expect(sender.pack(session, true, [])).rejects.toMatchObject({ name: "MoveProblem" });
  },
);

function seal(body: Buffer) {
  return Buffer.concat([body, createHash("sha256").update(body).digest()]);
}

test("rejects a changed byte, false sizes, truncation and corrupt Git objects", async () => {
  write(source, "new", "a unique blob");
  const data = await buffer((await sender.pack(session, true, [])).stream);
  const wrong = Buffer.from(data);
  wrong[wrong.indexOf("a unique blob")] ^= 1;
  for (const bad of [
    wrong,
    seal(wrong.subarray(0, -32)),
    data.subarray(0, -5),
    Buffer.concat([data, Buffer.of(0)]),
  ]) {
    await expect(receiver.receive(offer(data.length), pieces(bad))).rejects.toThrow();
    expect(new SessionStore(b.db).sessions()).toHaveLength(0);
  }
  await expect(receiver.receive(offer(1_000_000_001), pieces(data))).rejects.toThrow(/1000000001/);
  expect(readdirSync(join(b.dataDir, "session-moves"))).toEqual([]);
});

test("an older sender with no worktree information cannot move a family with code", async () => {
  addMoveFamily(a, "p");
  const packed = await sender.pack(session, true, []);
  const data = await buffer(packed.stream);
  const end = 4 + data.readUInt32BE();
  const header = JSON.parse(data.toString("utf8", 4, end));
  delete header.members[0].checkedWorktrees;
  const old = seal(Buffer.concat([frame(header), data.subarray(end, -32)]));
  await expect(receiver.receive(offer(old.length), pieces(old))).rejects.toThrow(
    "sending computer",
  );
});

test.each([false, true])(
  "a separate child worktree blocks code until removed (removed: %s)",
  async (removed) => {
    addMoveFamily(a, "p");
    const store = new SessionStore(a.db);
    const folder = join(root, "helper");
    git(env, source, "worktree", "add", "-b", "helper", folder);
    if (!removed) write(folder, "own", "work");
    store.insertWorktree({
      id: "tree",
      session: "child",
      project: "p",
      repository: join(source, ".git"),
      folder,
      sessionFolder: folder,
      branch: "helper",
      base: { kind: "current" },
      baseCommit: git(env, source, "rev-parse", "HEAD").trim(),
      state: "ready",
      created: 1,
      removed: null,
      lastTurnEnd: null,
    });
    store.attachWorktree("child", "tree");
    if (!removed) {
      await expect(sender.pack(session, true, [])).rejects.toThrow("Helper");
      await roundTrip(false);
    } else {
      git(env, source, "worktree", "remove", folder);
      store.setWorktreeState("tree", "removed", 2);
      expect((await roundTrip()).worktree).toBeTruthy();
    }
  },
);

test("a queued recording can reuse history with a duration", async () => {
  addMoveFamily(a, "p");
  const wav = testWave(new Int16Array(8000), 8000);
  const audio = {
    id: "old",
    name: "sound.wav",
    kind: "audio",
    mediaType: "audio/wav",
    size: wav.length,
    durationMs: 1000,
  };
  a.db
    .prepare("UPDATE attachments SET name=?,file=?,kind=?,media_type=?,size=? WHERE id='old'")
    .run(audio.name, audio.name, audio.kind, audio.mediaType, audio.size);
  write(a.dataDir, "attachments/old/sound.wav", wav);
  a.db
    .prepare(
      "UPDATE timeline_items SET body=json_set(body,'$.attachments',json(?)) WHERE id='picture'",
    )
    .run(JSON.stringify([audio]));
  const files = new AttachmentStore(a.db);
  files.returnEntry(session, "next", 3);
  files.queue(["old"], session, "next", 4);
  const { id } = await roundTrip(false);
  expect(new AttachmentStore(b.db).ofEntry(id, "next")).toMatchObject([{ kind: "audio" }]);
});

test.each([
  [session, true],
  ["child", true],
  [session, false],
  ["child", false],
] as const)(
  "a waiting message can reuse a picture sent by %s (current receiver: %s)",
  async (owner, current) => {
    addMoveFamily(a, "p");
    if (owner === "child")
      a.db.exec(
        "UPDATE timeline_items SET session_id='child' WHERE id='picture'; UPDATE sessions SET seq=2 WHERE id='child'",
      );
    const files = new AttachmentStore(a.db);
    files.returnEntry(session, "next", 3);
    files.queue(["old"], session, "next", 4);
    expect(await sender.look(session)).toMatchObject({ state: "ready" });
    const { id } = await roundTrip(false, current);
    const store = new SessionStore(b.db);
    const moved = owner === session ? id : store.runChild(id, "run")!;
    const item = timelineItemSchema.parse(JSON.parse(store.item(moved, "picture")!.body));
    if (item.kind !== "user") throw new Error();
    const picture = item.attachments![0].id;
    const imported = new AttachmentStore(b.db);
    const [queued] = imported.ofEntry(id, "next");
    if (current) expect(queued.id).toBe(picture);
    else {
      expect(queued.id).not.toBe(picture);
      expect(readFileSync(join(b.dataDir, "attachments", queued.id, queued.file))).toEqual(
        readFileSync(join(b.dataDir, "attachments", picture, queued.file)),
      );
    }
    expect(imported.returnEntry(id, "next", 5)).toEqual(current ? [picture] : []);
    expect(imported.get(picture)?.state).toBe("sent");
  },
);

test("an independently archived child moves with its parent and stays archived", async () => {
  addMoveFamily(a, "p");
  a.db.exec(
    "UPDATE sessions SET agent='test'; UPDATE sessions SET model='small', thinking_level='high' WHERE id='child'",
  );
  const { sessions } = setup({ db: a.db });
  try {
    const live = a.live;
    a.live = (id) => ({ ...live(id), ...sessions.moveLive(id, true) });
    await sessions.archive({ session: "child", archived: true });
    await expect(
      sender.pack(session, false, [], undefined, { familyDetails: false, quickReplies: false }),
    ).rejects.toThrow("receiving computer");
    expect(await sender.look(session)).toMatchObject({ state: "ready" });
    const record = await roundTrip(false);
    const store = new SessionStore(b.db);
    expect(record.archivedAt).toBeNull();
    expect(store.session(store.runChild(record.id, "run")!)).toMatchObject({
      archivedAt: new SessionStore(a.db).session("child")!.archivedAt,
      model: "small",
      thinkingLevel: "high",
    });
  } finally {
    await sessions.close();
  }
});

test.each(["answered", "dismissed"])(
  "a child's %s question links to its moved parent",
  async (outcome) => {
    addMoveFamily(a, "p");
    const item = {
      id: "question",
      kind: "request",
      request: "q",
      time: 2,
      seq: 2,
      rev: 2,
      outcome,
      details: {
        kind: "question",
        questions: [{ text: "Ready?", header: null, options: [], written: true, multiple: false }],
      },
      ...(outcome === "answered" && { answers: [{ chosen: [], written: "Yes" }] }),
      answeredBy: { session },
    };
    new SessionStore(a.db).insertItem("child", {
      id: item.id,
      seq: 2,
      rev: 2,
      open: false,
      body: JSON.stringify(item),
    });
    a.db.exec("UPDATE sessions SET seq=2 WHERE id='child'");
    const { id } = await roundTrip(false);
    const store = new SessionStore(b.db);
    const child = store.runChild(id, "run")!;
    expect(JSON.parse(store.item(child, item.id)!.body)).toMatchObject({
      answeredBy: { session: id },
    });
  },
);

test("moves a family with files, queue, page history, proofs and links even when old ids already exist", async () => {
  const { attachment, png } = addMoveFamily(a, "p");
  const links = new LinkStore(a.db);
  const place = {
    forge: "github",
    repository: { host: "github.com", owner: "example", name: "project" },
    linkedAt: 3,
  };
  const fields = {
    number: 3,
    url: null,
    title: "Fix",
    state: "open" as const,
    linkedBy: "person",
    checkedAt: 3,
  };
  links.saveIssue(session, { ...place, ...fields }, "named");
  links.savePull(
    session,
    {
      ...place,
      pullRequest: {
        ...fields,
        base: "main",
        head: "topic",
        headCommit: "a".repeat(40),
        checks: {
          summary: "none",
          counts: { failed: 0, passed: 0, pending: 0, skipped: 0 },
          items: [],
          truncated: false,
        },
      },
    },
    "named",
  );
  b.db.exec(
    "INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq) VALUES ('first','p','fake','Existing','idle',1,1,0)",
  );
  new AttachmentStore(b.db).insert({ ...attachment, file: "photo.png", since: 2 });
  const preview = await sender.look(session);
  const packed = await sender.pack(session, false, []);
  expect(preview).toMatchObject({
    bytes: packed.bytes,
    contents: {
      items: 6,
      attachments: 2,
      proofs: 1,
      pages: 1,
      queued: 1,
      subagents: 1,
      pulls: 1,
      issues: 1,
    },
  });
  expect(await sender.look(session)).toMatchObject({ reason: "changing" });
  const move = offer(packed.bytes, false);
  await receiver.receive(move, packed.stream);
  expect(existsSync(join(b.dataDir, "pages"))).toBe(false);
  const id = await receiver.finish(move.id);
  checkMoveFamily(b, id, png);
  expect(new SessionStore(b.db).session(session)?.title).toBe("Existing");
  expect(new LinkStore(b.db).issues(id)).toMatchObject([{ number: 3 }]);
  expect(new LinkStore(b.db).pulls(id)).toMatchObject([{ pullRequest: { number: 3 } }]);
});

test("refuses every busy or ineligible session before packing", async () => {
  const live = a.live(session);
  for (const [key, reason] of [
    ["turn", "turn"],
    ["changing", "changing"],
    ["question", "question"],
    ["guestCanWrite", "guest"],
  ]) {
    a.live = () => ({ ...live, [key]: true });
    expect(await sender.look(session)).toMatchObject({ state: "refused", reason });
    await expect(sender.pack(session, false, [])).rejects.toThrow();
  }
  a.live = () => live;
  a.db.exec(
    "INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,parent_id) VALUES ('helper','p','fake','','working',1,2,0,'first')",
  );
  expect(await sender.look("helper")).toMatchObject({ reason: "subagent" });
  expect(await sender.look(session)).toMatchObject({ reason: "subagent-running" });
  a.db
    .prepare("UPDATE sessions SET started_away=? WHERE id='first'")
    .run("away-from:" + computer + ":caller");
  expect(await sender.look(session)).toMatchObject({ reason: "away" });
  a.db.exec(`UPDATE sessions SET started_away=NULL;
    INSERT INTO missions(id,definition,state,created,updated,seen_at,told_at) VALUES('m','{}','active',1,1,0,0);
    INSERT INTO mission_sessions(session,mission,state) VALUES('first','m','ready')`);
  expect(await sender.look(session)).toMatchObject({ reason: "mission" });
});

test("bounds concurrent moves, discards a staged move and recovers after a restart", async () => {
  const data = await buffer((await sender.pack(session, false, [])).stream);
  const move = offer(data.length, false);
  await receiver.receive(move, pieces(data));
  await receiver.receive({ ...move, id: "second" }, pieces(data));
  await expect(receiver.receive({ ...move, id: "third" }, pieces(data))).rejects.toThrow();
  await receiver.discard(move.id);
  await expect(receiver.finish(move.id)).rejects.toThrow();
  const restarted = new SessionMovePacking(b);
  await restarted.recover();
  expect(readdirSync(join(b.dataDir, "session-moves"))).toEqual([]);
  expect(new SessionStore(b.db).sessions()).toEqual([]);
  await restarted.receive(move, pieces(data));
  const id = await restarted.finish(move.id);
  const again = new SessionMovePacking(b);
  await again.recover();
  expect(await again.finish(move.id)).toBe(id);
});

test("a failed publication rolls the branch, folder, receipt and session back together", async () => {
  const packed = await sender.pack(session, true, []);
  const move = offer(packed.bytes);
  await receiver.receive(move, packed.stream);
  b.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON timeline_items BEGIN SELECT RAISE(ABORT,'failed'); END",
  );
  await expect(receiver.finish(move.id)).rejects.toThrow();
  expect(receiver.finished(move.id)).toBeUndefined();
  expect(new SessionStore(b.db).sessions()).toEqual([]);
  expect(readdirSync(b.worktreeFolder())).toEqual([]);
  expect(git(env, target, "branch", "--list", "main-2")).toBe("");
});

test("rejects resealed records with excessive counts, duplicate ids, foreign sessions or active items", async () => {
  const packed = await sender.pack(session, false, []);
  const data = await buffer(packed.stream);
  const end = data.readUInt32BE() + 4;
  const json = data.toString("utf8", 4, end);
  const content = data.subarray(end, -32);
  for (const modified of [
    json.replace('"items":1', '"items":100001'),
    json.replace("first", "other"),
    json.replace('"queue":0', '"queue":21'),
    json.replace('"seq":1', '"seq":0'),
  ]) {
    const bad = seal(Buffer.concat([frame(JSON.parse(modified)), content]));
    await expect(receiver.receive(offer(bad.length, false), pieces(bad))).rejects.toThrow();
  }
  const two = frame(
    JSON.parse(json.replace('"items":1', '"items":2').replace('"seq":1', '"seq":2')),
  );
  for (const item of [
    { id: "msg", kind: "user", text: "Duplicate" },
    { id: "response", kind: "thinking", streaming: true, text: "Open" },
    {
      id: "response",
      kind: "proof",
      proof: "../unsafe",
      title: "Test",
      advice: "OK",
      state: "ready",
      shows: { kind: "picture" },
    },
  ]) {
    const bad = seal(
      Buffer.concat([
        two,
        content,
        frame({ item: { ...item, seq: 2, rev: 2, time: 2 }, child: null }),
      ]),
    );
    await expect(receiver.receive(offer(bad.length, false), pieces(bad))).rejects.toThrow();
  }
});

function frame(value: unknown) {
  const body = Buffer.from(JSON.stringify(value));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

test("valid hashes do not let a tree write outside or use an invalid branch", async () => {
  const base = (await buffer((await sender.pack(session, false, [])).stream)).subarray(0, -32);
  const head = git(env, target, "rev-parse", "HEAD").trim();
  const index = git(env, target, "rev-parse", "HEAD^{tree}").trim();
  const blob = Buffer.from(git(env, target, "rev-parse", "HEAD:file").trim(), "hex");
  for (const [mode, path, branch] of [
    ["100644", "..", "topic"],
    ["100644", ".git", "topic"],

    ["100644", "file", "-f"],
    ["100644", "file", "../out"],
  ]) {
    const tree = Buffer.concat([Buffer.from(mode + " " + path + "\0"), blob]);
    const work = createHash("sha1")
      .update("tree " + tree.length + "\0")
      .update(tree)
      .digest("hex");
    const bytes = seal(
      Buffer.concat([
        base,
        frame({ head, index, work, branch, count: 1 }),
        Buffer.from(work + " tree " + tree.length + "\n"),
        tree,
        Buffer.from("\n"),
      ]),
    );
    await expect(receiver.receive(offer(bytes.length), pieces(bytes))).rejects.toThrow();
  }
  expect(git(env, target, "branch", "--list", "topic")).toBe("");
  expect(new SessionStore(b.db).sessions()).toHaveLength(0);
});

test("a stalled stream can be discarded and leaves room to retry", async () => {
  const packed = await sender.pack(session, false, []);
  const move = offer(packed.bytes, false);
  let begin!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const end = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* silent() {
    begin();
    await end;
    yield Buffer.of(0);
  }
  const receive = expect(receiver.receive(move, silent())).rejects.toThrow();
  await started;
  await receiver.discard(move.id);
  release();
  await receive;
  expect(readdirSync(join(b.dataDir, "session-moves"))).toEqual([]);
  await receiver.receive(move, packed.stream);
  await receiver.discard(move.id);
});

test("checks free space before reading the first byte", async () => {
  const size = 12345;
  const free = vi.spyOn(disk, "freeSpace").mockReturnValue(disk.fullBelow + size - 1);
  const read = vi.fn();
  try {
    expect(await receiver.space("p", size, true)).toBe(false);
    await expect(receiver.receive(offer(size), { [Symbol.asyncIterator]: read })).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  } finally {
    free.mockRestore();
  }
});

test("after stopping just as Git creates the branch the next start removes only our worktree and branch", async () => {
  const packed = await sender.pack(session, true, []);
  const move = offer(packed.bytes);
  await receiver.receive(move, packed.stream);
  const run = b.git;
  let stopped = false;
  b.git = async (command) => {
    if (stopped) throw new Error("Stopped");
    const result = await run(command);
    if (command.args.includes("update-ref")) {
      stopped = true;
      throw new Error("Stopped");
    }
    return result;
  };
  await expect(receiver.finish(move.id)).rejects.toThrow();
  b.db
    .prepare("INSERT INTO session_move_receipts(id,pending) VALUES(?,?)")
    .run("other", JSON.stringify({ media: [] }));
  await new SessionMovePacking(b).recover();
  expect(b.log).toHaveBeenCalledOnce();
  expect(b.db.prepare("SELECT id FROM session_move_receipts").all()).toEqual([{ id: move.id }]);
  b.git = run;
  expect(git(env, target, "branch", "--list", "main-2")).toContain("main-2");
  await new SessionMovePacking(b).recover();
  expect(git(env, target, "branch", "--list", "main-2")).toBe("");
  expect(git(env, target, "branch", "--list", "main")).toContain("main");
  expect(readdirSync(b.worktreeFolder())).toEqual([]);
  expect(new SessionStore(b.db).sessions()).toHaveLength(0);
});

test("keeps a free branch and a staged deletion, and streams a large file", async () => {
  git(env, source, "switch", "-c", "topic/work");
  git(env, source, "rm", "file");
  write(source, "big", Buffer.alloc(2_000_000, 17));
  expect(await sender.look(session)).toMatchObject({ repository: { changed: 1, untracked: 1 } });
  const packed = await sender.pack(session, true, await receiver.have("p"));
  const move = offer(packed.bytes);
  let chunks = 0;
  async function* count() {
    for await (const chunk of packed.stream) {
      chunks++;
      yield chunk;
    }
  }
  await receiver.receive(move, count());
  const id = await receiver.finish(move.id);
  const tree = new SessionStore(b.db).session(id)!.worktree!;
  expect(chunks).toBeGreaterThan(10);
  expect(tree.branch).toBe("topic/work");
  expect(git(env, tree.folder, "diff", "--cached", "--name-status")).toBe("D\tfile\n");
  expect(readFileSync(join(tree.folder, "big")).equals(Buffer.alloc(2_000_000, 17))).toBe(true);
});

function outsideGit(b: MovePackingOptions) {
  const plain = b.dataDir + "-plain";
  mkdirSync(plain);
  b.projectFolder = () => plain;
  b.db.prepare("UPDATE projects SET path=?").run(plain);
  const run = b.git;
  b.git = (cmd) => run({ ...cmd, args: ["--git-dir=" + join(plain, ".git"), ...cmd.args] });
  return plain;
}

test("a folder outside Git takes only the conversation and never creates a worktree", async () => {
  const plain = outsideGit(b);
  const packed = await sender.pack(session, false, []);
  const move = offer(packed.bytes, false);
  await receiver.receive(move, packed.stream);
  const id = await receiver.finish(move.id);
  expect(new SessionStore(b.db).session(id)?.worktree).toBeNull();
  expect(readdirSync(plain)).toEqual([]);
  await expect(receiver.space("p", 1, true)).rejects.toMatchObject({
    name: "MoveProblem",
    message: expect.stringContaining("repository"),
  });
});

test("counts what stays and refuses oversized new files before copying", async () => {
  a.db.exec(`INSERT INTO side_chats(id,session_id,agent,created,asked,deleted_at) VALUES
      ('side','first','fake',1,1,NULL),
      ('another','first','fake',2,1,${Number.MAX_SAFE_INTEGER}),
      ('archived','first','fake',3,1,${Number.MAX_SAFE_INTEGER - 1}),
      ('blank','first','fake',4,0,${Number.MAX_SAFE_INTEGER});
    INSERT INTO guest_links(id,session,name,scope,after,lasts,suggest,made,until,secret) VALUES('guest','first','G','all',1,'hour',0,1,9000000000000,'secret');
    INSERT INTO schedules(id,definition,enabled,updated_at) VALUES('job','{"target":{"kind":"self","session":"first"}}',1,2)`);
  write(source, "big", "");
  truncateSync(join(source, "big"), 1_000_000_010);
  expect(await sender.look(session)).toMatchObject({
    stays: { sideChats: 2, guestLinks: 1, automations: 1 },
  });
  await expect(sender.pack(session, true, [])).rejects.toMatchObject({
    name: "MoveProblem",
    bytes: expect.any(Number),
  });
  expect((await buffer((await sender.pack(session, false, [])).stream)).includes("secret")).toBe(
    false,
  );
});

test("concurrent moves to one repository get separate branches and a third move is refused", async () => {
  const data = await buffer((await sender.pack(session, true, [])).stream);
  const move = offer(data.length);
  await Promise.all(["one", "two"].map((id) => receiver.receive({ ...move, id }, pieces(data))));
  await expect(receiver.receive(move, pieces(data))).rejects.toThrow();
  const ids = await Promise.all(["one", "two"].map((id) => receiver.finish(id)));
  const store = new SessionStore(b.db);
  expect(
    ids.map((id) => store.session(id)!.worktree!.branch).sort((a, b) => a.localeCompare(b)),
  ).toEqual(["main-2", "main-3"]);
});

async function roundTrip(code = true, current = true) {
  const packed = await sender.pack(session, code, await receiver.have("p"), undefined, {
    familyDetails: current,
    quickReplies: current,
  });
  const move = offer(packed.bytes, code);
  await receiver.receive(move, packed.stream);
  const id = await receiver.finish(move.id);
  return new SessionStore(b.db).session(id)!;
}

test.each([
  [true, false],
  [false, false],
  [true, true],
])("a depth-one clone shares a commit with its source (code %s, ahead %s)", async (code, ahead) => {
  write(source, "file", "second");
  commitAll(env, source);
  const shallow = join(root, "shallow");
  git(env, root, "clone", "-q", "--depth=1", "file://" + source, shallow);
  b.projectFolder = () => shallow;
  b.db.prepare("UPDATE projects SET path=?").run(shallow);
  expect(git(env, shallow, "rev-list", "--count", "HEAD").trim()).toBe("1");
  if (ahead) {
    write(source, "file", "third");
    commitAll(env, source);
  }
  const arrived = await roundTrip(code);
  expect(readFileSync(join(arrived.worktree!.folder, "file"), "utf8")).toBe(
    ahead ? "third" : "second",
  );
});

test("an empty source has no shared history for a manual conversation move", async () => {
  const empty = join(root, "empty");
  initRepository(env, empty);
  a.projectFolder = () => empty;
  await expect(sender.pack(session, false, await receiver.have("p"))).rejects.toMatchObject({
    kind: "history",
    message: expect.stringContaining("no commit in common"),
  });
});

test("a malformed Git config is identified at the first space check", async () => {
  write(target, ".git/config", "[private");
  await expect(receiver.space("p", 0, true)).rejects.toMatchObject({
    kind: "repository",
    message: expect.stringContaining("The repository there is damaged"),
  });
});

test("only a shared commit permits code, including when the sender omitted have", async () => {
  git(env, target, "remote", "remove", "origin");
  git(env, target, "switch", "--orphan", "foreign");
  write(target, "file", "unrelated");
  commitAll(env, target);
  git(env, target, "branch", "-D", "main");
  const problem = {
    message: "The two projects have no commit in common. Choose another folder.",
    name: "MoveProblem",
  };
  const packed = await sender.pack(session, true, []);
  await expect(receiver.receive(offer(packed.bytes), packed.stream)).rejects.toMatchObject(problem);
  await expect(sender.pack(session, true, await receiver.have("p"))).rejects.toMatchObject(problem);
});

test("a repository with no commits can take the first history", async () => {
  const empty = join(root, "empty");
  initRepository(env, empty);
  b.projectFolder = () => empty;
  expect(await receiver.have("p")).toEqual([]);
  expect((await roundTrip()).worktree?.branch).toBe("main-2");
  expect(git(env, empty, "rev-list", "--all", "--count")).toBe("1\n");
});

test("have starts with roots and branch tips and caps the newest history", async () => {
  const first = git(env, target, "rev-parse", "HEAD").trim();
  write(target, "other");
  commitAll(env, target);
  git(env, target, "branch", "older");
  const older = git(env, target, "rev-parse", "HEAD").trim();
  const input = Array.from(
    { length: 3502 },
    (_, i) =>
      "commit refs/heads/newest\ncommitter Test <test@example.com> " +
      (1000000000 + i) +
      " +0000\ndata 1\nx\n" +
      (i === 0 ? "from " + older + "\n" : "") +
      "\n",
  ).join("");
  execFileSync("git", ["fast-import", "--quiet"], { env, cwd: target, input });
  const have = await receiver.have("p");
  expect(have).toHaveLength(3500);
  expect(have[0]).toBe(first);
  expect(have.slice(1, 3)).toContain(older);
  expect(have.slice(1, 3)).toContain(git(env, target, "rev-parse", "newest").trim());
});

test("Linux names and symbolic links keep their exact bytes and destinations", async () => {
  write(source, "FILE", "upper");
  write(source, "CON", "reserved");
  symlinkSync("/absolute/missing", join(source, "link"));
  git(env, source, "add", "link");
  symlinkSync("../target", join(source, "other"));
  const folder = (await roundTrip()).worktree!.folder;
  expect(readlinkSync(join(folder, "link"))).toBe("/absolute/missing");
  expect(readlinkSync(join(folder, "other"))).toBe("../target");
  expect(readFileSync(join(folder, "FILE"), "utf8")).toBe("upper");
  expect(readFileSync(join(folder, "CON"), "utf8")).toBe("reserved");
  expect(git(env, folder, "ls-files", "-s", "link")).toContain("120000");
});

test("checkout permissions respect the umask", async () => {
  write(source, "scripts/run", "run");
  chmodSync(join(source, "scripts/run"), 0o755);
  const folder = (await roundTrip()).worktree!.folder;
  for (const [path, mode] of [
    ["", 0o755],
    ["file", 0o644],
    ["scripts", 0o755],
    ["scripts/run", 0o755],
  ] as const)
    expect(statSync(join(folder, path)).mode & 0o777).toBe(mode & ~process.umask());
});

test("without code starts at the latest default branch commit even when the clone is behind", async () => {
  write(source, "file", "updated");
  commitAll(env, source);
  const tree = (await roundTrip(false)).worktree!;
  expect(git(env, tree.folder, "rev-parse", "HEAD")).toBe(git(env, source, "rev-parse", "HEAD"));
  expect(readFileSync(join(tree.folder, "file"), "utf8")).toBe("updated");
});

function partialClone(filter: string) {
  const partial = join(root, "partial");
  git(env, source, "config", "uploadpack.allowFilter", "true");
  git(env, root, "clone", "--filter=" + filter, "file://" + source, partial);
  b.projectFolder = () => partial;
  b.db.prepare("UPDATE projects SET path=?").run(partial);
  return partial;
}

test.each([
  ["blob:none", false],
  ["blob:none", true],
  ["tree:0", true],
] as const)(
  "without code gets missing files in a partial clone (%s, already fetched %s)",
  async (filter, fetched) => {
    const partial = partialClone(filter);
    write(source, "dir/file", "updated");
    commitAll(env, source);
    if (fetched) git(env, partial, "fetch", "origin");
    const tree = (await roundTrip(false)).worktree!;
    expect(readFileSync(join(tree.folder, "dir/file"), "utf8")).toBe("updated");
  },
);

test.each(["ls-remote", "fetch"])(
  "without code reports a default branch problem when %s times out",
  async (operation) => {
    write(source, "file", "updated");
    commitAll(env, source);
    const run = b.git;
    b.git = (command) =>
      run(command.args[0] === operation ? { ...command, startedAt: 0 } : command);
    await expect(roundTrip(false)).rejects.toMatchObject({
      kind: "default_branch",
      message: expect.stringContaining("default branch"),
    });
  },
);

test.each(["commit", "blob"])(
  "without code stops if a missing %s cannot be fetched",
  async (missing) => {
    const destination = missing === "blob" ? partialClone("blob:none") : target;
    write(source, "file", "updated");
    commitAll(env, source);
    if (missing === "blob") git(env, destination, "fetch", "origin");
    const run = b.git;
    b.git = async (command) => {
      const result = await run(command);
      if (command.args.includes("ls-remote"))
        git(env, destination, "remote", "set-url", "origin", join(root, "missing"));
      return result;
    };
    await expect(roundTrip(false)).rejects.toMatchObject({ kind: "default_branch" });
    expect(git(env, destination, "branch", "--list", "session")).toBe("");
  },
);

test.each(["main", "-d"])(
  "without code follows a changed default with cached remote HEAD %s",
  async (cached) => {
    git(env, source, "switch", "-c", "trunk");
    write(source, "file", "on trunk");
    commitAll(env, source);
    git(env, target, "fetch", "origin");
    git(env, target, "remote", "set-head", "origin", cached);
    const tree = (await roundTrip(false)).worktree!;
    expect(readFileSync(join(tree.folder, "file"), "utf8")).toBe("on trunk");
    expect(new SessionStore(b.db).worktree(tree.id)?.base).toMatchObject({ branch: "trunk" });
  },
);

test("without code refuses an unknown remote default instead of using a feature branch", async () => {
  git(env, target, "remote", "set-url", "origin", join(root, "missing"));
  git(env, target, "switch", "-c", "feature");
  write(target, "file", "unrelated");
  commitAll(env, target);
  await expect(roundTrip(false)).rejects.toMatchObject({
    message: expect.stringContaining("default branch"),
    kind: "default_branch",
  });
  expect(git(env, target, "branch", "--list", "session")).toBe("");
});

test("without code checks out the destination's submodules uninitialized", async () => {
  write(source, ".gitmodules", '[submodule "lib"]\n path = lib\n url = ./lib\n');
  git(env, source, "add", ".gitmodules");
  git(
    env,
    source,
    "update-index",
    "--add",
    "--cacheinfo",
    "160000",
    git(env, source, "rev-parse", "HEAD").trim(),
    "lib",
  );
  git(env, source, "commit", "-qm", "submodule");
  git(env, target, "fetch", "origin");
  await expect(sender.look(session)).resolves.toMatchObject({
    repository: { problem: expect.stringContaining("submodules") },
  });
  const folder = (await roundTrip(false)).worktree!.folder;
  expect(readFileSync(join(folder, ".gitmodules"), "utf8")).toContain("lib");
  expect(git(env, folder, "ls-files", "-s", "lib")).toContain("160000");
  expect(git(env, folder, "status", "--porcelain")).toBe("");
});

test("without code follows the remote even when the destination has no commits yet", async () => {
  const empty = join(root, "empty");
  initRepository(env, empty);
  git(env, empty, "remote", "add", "origin", source);
  b.projectFolder = () => empty;
  b.db.prepare("UPDATE projects SET path=?").run(empty);
  const tree = (await roundTrip(false)).worktree!;
  expect(git(env, tree.folder, "rev-parse", "HEAD")).toBe(git(env, source, "rev-parse", "HEAD"));
});

test("without code isolates an empty destination from uncommitted files", async () => {
  const empty = join(root, "empty");
  const original = join(root, "original");
  initRepository(env, original);
  a.projectFolder = () => original;
  initRepository(env, empty);
  b.projectFolder = () => empty;
  b.db.prepare("UPDATE projects SET path=?").run(empty);
  write(empty, "private", "leave alone");
  const tree = (await roundTrip(false)).worktree!;
  expect(tree.folder).not.toBe(empty);
  expect(existsSync(join(tree.folder, "private"))).toBe(false);
  expect(git(env, tree.folder, "branch", "--show-current").trim()).toBe(tree.branch);
  expect(readFileSync(join(empty, "private"), "utf8")).toBe("leave alone");
  expect(git(env, empty, "rev-list", "--all", "--count")).toBe("0\n");
});

test("a conversation without queued messages still uses the original format", async () => {
  const data = await buffer((await sender.pack(session, false, [])).stream);
  const header = JSON.parse(data.toString("utf8", 4, 4 + data.readUInt32BE()));
  expect(header.version).toBe(1);
  expect(header.members[0]).not.toHaveProperty("archivedAt");
  expect(header.members[0]).not.toHaveProperty("archiveGroup");
  await receiver.receive(offer(data.length, false), pieces(data));
  expect(await receiver.finish("ticket-id")).toBeTruthy();
});

test("an older receiver cannot accept a queue and discard the sender", async () => {
  addMoveFamily(a, "p");
  a.db.exec("UPDATE queue_entries SET sender='child',ceiling='ask',hops=1");
  const data = await buffer((await sender.pack(session, false, [])).stream);
  expect(JSON.parse(data.toString("utf8", 4, 4 + data.readUInt32BE()))).toMatchObject({
    version: 2,
  });
});

test("an older sender's queue cannot silently arrive as personal messages", async () => {
  new SessionStore(a.db).appendEntry(session, {
    id: "next",
    text: "check this",
    kind: "follow-up",
    at: 1,
  });
  const data = await buffer((await sender.pack(session, false, [])).stream);
  const end = 4 + data.readUInt32BE();
  const header = data.toString("utf8", 4, end).replace('"version":2', '"version":1');
  const old = seal(Buffer.concat([frame(JSON.parse(header)), data.subarray(end, -32)]));
  await expect(receiver.receive(offer(old.length, false), pieces(old))).rejects.toThrow("queue");
  expect(new SessionStore(b.db).sessions()).toEqual([]);
});

test.each(["ended its turn: done.", "is waiting for an answer to question q1."])(
  "a moved subagent message stays recognizable: %s",
  async (rest) => {
    addMoveFamily(a, "p");
    const text = 'Subagent "Helper" (child) ' + rest + " See (child) for details.";
    const from = { session: "child" };
    new SessionStore(a.db).appendEntry(session, {
      id: "report",
      kind: "follow-up",
      text,
      at: 2,
      origin: { ...from, ceiling: "ask", hops: 1 },
    });
    const record = await roundTrip(false);
    const entry = setup({ db: b.db }).sessions.queue({ session: record.id }).entries[1]!;
    expect(subagentWord(entry)).toEqual(subagentWord({ text, from }));
    expect(entry.text).toContain("See (child) for details.");
  },
);

test("held messages still show the moved child and the sender left behind", async () => {
  addMoveFamily(a, "p");
  for (const db of [a.db, b.db])
    db.exec(
      "INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq) VALUES('other','p','fake','Other','idle',1,2,0)",
    );
  const distant = awaySessionId({ role: "from", computer: randomUUID(), session: "third" });
  a.db.exec(
    "UPDATE timeline_items SET body=json_set(body,'$.from',json_object('session','other')) WHERE id='msg'",
  );
  for (const id of ["child", "other", distant])
    new SessionStore(a.db).appendEntry(session, {
      id: randomUUID(),
      kind: "follow-up",
      text: "check " + id,
      at: 2,
      origin: { session: id, ceiling: "ask", hops: 2 },
    });
  const record = await roundTrip(false);
  const store = new SessionStore(b.db);
  const child = store.runChild(record.id, "run");
  const away = awaySessionId({ role: "from", computer, session: "other" });
  expect(JSON.parse(store.item(record.id, "msg")!.body)).toMatchObject({ from: { session: away } });
  const entries = setup({ db: b.db }).sessions.queue({ session: record.id }).entries;
  expect(entries.slice(1)).toMatchObject([
    { from: { session: child } },
    { from: { session: away } },
    { from: { session: distant } },
  ]);
  expect(store.queue(record.id).slice(1)).toMatchObject(
    [child, away, distant].map((session) => ({
      kind: "held",
      origin: { session, ceiling: "ask", hops: 2 },
    })),
  );
});

test("uses local HEAD when there is no remote", async () => {
  git(env, target, "remote", "remove", "origin");
  write(target, "file", "local");
  commitAll(env, target);
  expect(readFileSync(join((await roundTrip(false)).worktree!.folder, "file"), "utf8")).toBe(
    "local",
  );
});

test("holds all queue kinds", async () => {
  const store = new SessionStore(a.db);
  for (const kind of ["follow-up", "pending", "steer", "held"] as const)
    store.appendEntry(session, { id: kind, kind, text: kind, at: 1 });
  const record = await roundTrip(false);
  expect(new SessionStore(b.db).queue(record.id).map((entry) => entry.kind)).toEqual(
    Array(4).fill("held"),
  );
});

test.each([
  { agent: "codex", model: "large", fast: true },
  { agent: "claudecode", model: null, ultracode: true },
  { agent: "claudecode", model: "large", fast: true, ultracode: true },
])("keeps model settings there and back for %o", async (settings) => {
  outsideGit(a);
  outsideGit(b);
  const { agent, model } = settings;
  a.db.prepare("UPDATE sessions SET agent=?, model=? WHERE id='first'").run(agent, model);
  a.db
    .prepare("INSERT INTO session_model_choices VALUES ('first', ?, ?)")
    .run(Number(!!settings.fast), Number(!!settings.ultracode));
  let id = session;
  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    const { agent, mode, model, thinkingLevel, fast, ultracode } = published(
      new SessionStore(from.db).session(id)!,
      undefined,
      0,
    ).data;
    if (agent === "codex") expect(fast).toBeUndefined();
    const preview = await new SessionMovePacking(from).look(id);
    if (preview.state !== "ready") throw Error(preview.reason);
    to.db.exec("UPDATE projects SET trust='trusted'");
    const next = setup({ db: to.db, agent, capabilities: { models: true } });
    next.listing.models = next.listing.models.map((m) => ({ ...m, fast: true }));
    const chosen = await next.sessions.moveChoice(
      {
        agent,
        mode: permissionModeSchema.parse(mode),
        model: model ?? null,
        thinkingLevel: thinkingLevel ?? null,
        fast: preview.fast ?? fast,
        ultracode,
      },
      { get: async () => ({ state: "ready", version: null }) },
    );
    expect(chosen).toMatchObject(settings);
    const packed = await new SessionMovePacking(from).pack(id, false, []);
    const destination = new SessionMovePacking(to);
    await destination.receive(
      { ...offer(packed.bytes, false), session: id, chosen: chosen! },
      packed.stream,
    );
    id = await destination.finish("ticket-id");
    expect(new SessionStore(to.db).session(id)).toMatchObject(settings);
    next.sessions.publishMove(id);
    next.sessions.send({ session: id, text: "Continue" });
    await tick();
    expect(next.opened[0]?.options).toMatchObject({
      ...(settings.fast && { fast: true }),
      ...(ultracode && { ultracode }),
    });
    next.report({ type: "turn-ended", outcome: "done" });
    await next.sessions.close();
  }
});

test("moves clean default worktrees there and back and carries new files on the next move", async () => {
  a.worktreeFolder = () => worktreeFolder(null, a.dataDir);
  b.worktreeFolder = () => worktreeFolder(null, b.dataDir);
  const there = await roundTrip();
  const back = await receiver.pack(there.id, true, await sender.have("p"));
  await sender.receive({ ...offer(back.bytes), session: there.id }, back.stream);
  const home = new SessionStore(a.db).session(await sender.finish("ticket-id"))!;
  expect(readFileSync(join(home.worktree!.folder, "file"), "utf8")).toBe("first");
  write(home.worktree!.folder, "extra", "more");
  const again = await sender.pack(home.id, true, await receiver.have("p"));
  await receiver.receive({ ...offer(again.bytes), id: "again", session: home.id }, again.stream);
  const last = new SessionStore(b.db).session(await receiver.finish("again"))!;
  expect(readFileSync(join(last.worktree!.folder, "extra"), "utf8")).toBe("more");
});

test.each(["direct", "linked", "worktrees"])(
  "refuses a project inside server data (%s)",
  async (kind) => {
    const folder = join(a.dataDir, kind, "repo");
    mkdirSync(folder, { recursive: true });
    git(env, root, "clone", "-q", source, folder);
    const alias = join(root, "alias");
    symlinkSync(folder, alias);
    a.projectFolder = () => (kind === "linked" ? alias : folder);
    expect(await sender.look(session)).toMatchObject({
      repository: { problem: expect.any(String) },
    });
    await expect(sender.pack(session, true, [])).rejects.toMatchObject({ name: "MoveProblem" });
  },
);

test("the new worktree index is fresh before the first look", async () => {
  const there = await roundTrip();
  expect(git(env, there.worktree!.folder, "diff-files", "--name-only")).toBe("");
  expect(await receiver.look(there.id)).toMatchObject({ repository: { changed: 0 } });
});

test("looking past stale file times leaves the original index alone", async () => {
  git(
    env,
    source,
    "update-index",
    "--cacheinfo",
    "100644",
    git(env, source, "rev-parse", "HEAD:file").trim(),
    "file",
  );
  const before = readFileSync(join(source, ".git/index"));
  write(source, "file", "first");
  expect(await sender.look(session)).toMatchObject({ repository: { changed: 0 } });
  expect(readFileSync(join(source, ".git/index"))).toEqual(before);
});

test.each(["model", "thinking level"])(
  "rejects a child losing its confirmed %s with Ultracode",
  async (missing) => {
    addMoveFamily(a, "p");
    a.db.exec(
      "UPDATE sessions SET model='small', thinking_level='high' WHERE id='child'; INSERT INTO session_model_choices VALUES ('child', 0, 1)",
    );
    const preview = await sender.look(session);
    if (preview.state !== "ready") throw Error(preview.reason);
    b.choose = async (wanted) => ({
      ...wanted,
      model: missing === "model" ? null : wanted.model,
      thinkingLevel: null,
    });
    const packed = await sender.pack(session, false, []);
    await expect(
      receiver.receive(
        { ...offer(packed.bytes, false), children: preview.children },
        packed.stream,
      ),
    ).rejects.toMatchObject({ name: "MoveProblem" });
  },
);

test("a finished child's model choice is checked in the receiving folder", async () => {
  addMoveFamily(a, "p");
  a.db.exec("UPDATE sessions SET model='small' WHERE id='child'");
  b.db.exec("UPDATE projects SET id='destination' WHERE id='p'");
  const checked: { project: string; agent: string }[] = [];
  b.choose = async ({ project, ...wanted }) => {
    checked.push({ project, agent: wanted.agent });
    return wanted;
  };
  const packed = await sender.pack(session, false, []);
  const move = { ...offer(packed.bytes, false), project: "destination" };
  await receiver.receive(move, packed.stream);
  await receiver.finish(move.id);
  expect(checked).toEqual([{ project: "destination", agent: "fake" }]);
});

test("a finished child's accepted speed is checked again on import", async () => {
  addMoveFamily(a, "p");
  a.db.exec(
    "UPDATE sessions SET model='small' WHERE id='child'; INSERT INTO session_model_choices VALUES ('child', 1, 0)",
  );
  const preview = await sender.look(session);
  if (preview.state !== "ready") throw Error(preview.reason);
  expect(preview.children).toMatchObject([{ id: "child", fast: true, model: "small" }]);
  const choose = vi.fn(async (wanted: IncomingMove["chosen"]) => ({ ...wanted, fast: false }));
  b.choose = choose;
  const packed = await sender.pack(session, false, []);
  const move = { ...offer(packed.bytes, false), children: preview.children };
  move.refreshed.add("fake");
  await expect(receiver.receive(move, packed.stream)).rejects.toMatchObject({
    name: "MoveProblem",
  });
  expect(choose).toHaveBeenCalledWith(expect.objectContaining({ fast: true }), move.refreshed);
});

test.each([
  ["small", "high"],
  ["small", null],
  [null, null],
])(
  "checks a finished child's model and level on arrival (%s, %s)",
  async (model, thinkingLevel) => {
    addMoveFamily(a, "p");
    a.db.exec("UPDATE sessions SET model='small',thinking_level='high' WHERE id='child'");
    a.db.exec("INSERT INTO session_model_choices VALUES ('child', 1, 1)");
    const choose = vi.fn(async (wanted: IncomingMove["chosen"]) => ({
      ...wanted,
      model,
      thinkingLevel,
    }));
    b.choose = choose;
    const root = await roundTrip(false);
    const store = new SessionStore(b.db);
    expect(choose).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "fake",
        model: "small",
        thinkingLevel: "high",
        fast: true,
        ultracode: true,
      }),
      expect.any(Set),
    );
    expect(store.session(store.runChild(root.id, "run")!)).toMatchObject({ model, thinkingLevel });
  },
);

test("a broken destination history is reported without Git output", async () => {
  write(target, ".git/refs/heads/main", "f".repeat(40) + "\n");
  await expect(receiver.have("p")).rejects.toThrow("The repository there is damaged");
});

test("manual conversation moves compare the source history without sending code", async () => {
  const have = await receiver.have("p");
  await expect(sender.pack(session, false, ["f".repeat(40)])).rejects.toThrow(
    "no commit in common",
  );
  const packed = await sender.pack(session, false, have);
  await receiver.receive(offer(packed.bytes, false), packed.stream);
  expect(await receiver.finish("ticket-id")).toBeTruthy();
});

test("a corrupt blob in a shared commit identifies the damaged destination", async () => {
  const oid = git(env, target, "rev-parse", "HEAD:file").trim();
  rmSync(join(target, ".git/objects", oid.slice(0, 2), oid.slice(2)));
  write(target, ".git/objects/" + oid.slice(0, 2) + "/" + oid.slice(2), "broken");
  await expect(roundTrip()).rejects.toThrow("The repository there is damaged");
});

test("a recorded worktree redirected into another data folder cannot be packed", async () => {
  b.worktreeFolder = () => worktreeFolder(null, b.dataDir);
  const there = await roundTrip();
  const folder = there.worktree!.folder;
  const other = join(b.dataDir, "elsewhere");
  git(env, root, "clone", "-q", source, other);
  rmSync(folder, { recursive: true });
  symlinkSync(other, folder);
  await expect(receiver.pack(there.id, true, [])).rejects.toMatchObject({ name: "MoveProblem" });
});

test("Git running out of room during packing gives a space problem", async () => {
  const run = a.git;
  a.git = async (command) =>
    command.args.includes("write-tree")
      ? {
          stdout: Buffer.alloc(0),
          stderr: "fatal: private: No space left on device",
          code: 128,
          cut: false,
        }
      : run(command);
  await expect(sender.pack(session, true, [])).rejects.toMatchObject({ kind: "space" });
});

test("a worktree whose ownership mark was replaced by a link stays out of the move", async () => {
  b.worktreeFolder = () => worktreeFolder(null, b.dataDir);
  const there = await roundTrip();
  const metadata = git(env, there.worktree!.folder, "rev-parse", "--absolute-git-dir").trim();
  const mark = join(metadata, markFile);
  rmSync(mark);
  write(root, "copy", there.worktree!.id);
  symlinkSync(join(root, "copy"), mark);
  await expect(receiver.pack(there.id, true, [])).rejects.toMatchObject({ name: "MoveProblem" });
});

test("Windows checkout rollback keeps a checkout with an unknown reparse point for retry", async () => {
  const plan = new SessionStore(b.db).worktree((await roundTrip(false)).worktree!.id)!;
  const checkout = { root: target, plan };
  const files = testWorktreeFiles();
  const run = vi.fn(b.git);
  const options = {
    ...b,
    windowsFiles: files,
    system: new Programs(true, { isFile: vi.fn(), readLauncher: vi.fn(), checkExecute: vi.fn() }),
    git: run,
  };
  files.hooks.unknown.add(join(plan.folder, "file"));
  await expect(undoCheckout(options, checkout)).rejects.toThrow(/Could not finish/);
  expect(files.removed).toEqual([]);
  files.hooks.unknown.clear();
  await undoCheckout(options, checkout);
  expect(existsSync(plan.folder)).toBe(false);
  expect(files.removed.at(-2)).toBe(plan.folder);
  expect(
    run.mock.calls.some(
      ([command]) => command.args.includes("remove") || command.args.includes("prune"),
    ),
  ).toBe(false);
});

test("a moved message retains the complete excerpt and keeps comments and page context in the handover", async () => {
  const text = [
    "main.ts, line 24",
    "> old",
    "Fix the label",
    "From Terminal 1:\n\n```\n" + "output\n".repeat(1000) + "```",
    "Keep this detail",
    "https://example.org/cart · button.pay",
    "x".repeat(3500),
  ].join("\n\n");
  a.db.prepare("UPDATE timeline_items SET body=json_set(body,'$.text',?) WHERE id='msg'").run(text);
  const record = await roundTrip(false);
  const store = new SessionStore(b.db);
  expect(store.firstMessage(record.id)?.text).toBe(text);
  const summary = store.handover(record.id, record.pendingHandover!, "fake");
  for (const detail of [
    "main.ts, line 24",
    "Fix the label",
    "Terminal 1",
    "output",
    "Keep this detail",
    "https://example.org/cart",
    "button.pay",
  ])
    expect(summary).toContain(detail);
});
