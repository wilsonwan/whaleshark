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
import { AttachmentStore } from "./attachments/store.ts";
import { LinkStore } from "./link-store.ts";
import { timelineItemSchema, type ItemContent } from "@whaleshark/protocol";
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
import { SessionMovePacking } from "./session-move-packing.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase } from "./test-connection.ts";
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
  a.db.exec(
    "INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,agent_reference,mode) VALUES('first','p','fake','Old title','idle',1,2,1,'private-reference','accept-edits')",
  );
  new SessionStore(a.db).insertItem(session, {
    id: "msg",
    seq: 1,
    rev: 1,
    open: false,
    body: JSON.stringify({ id: "msg", seq: 1, rev: 1, time: 1, kind: "user", text: "Keep going" }),
  });
});

afterEach(() => {
  a.db.close();
  b.db.close();
  rmSync(root, { recursive: true, force: true });
});

function offer(bytes: number, code = true): IncomingMove {
  return {
    id: "ticket-id",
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
  git(env, source, "switch", "-c", "new");
  write(source, "file", "later");
  commitAll(env, source);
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

function addItem(id: string, seq: number, content: ItemContent, owner = session) {
  const item = { ...content, id, seq, rev: seq, time: seq };
  const store = new SessionStore(a.db);
  store.insertItem(owner, { id, seq, rev: seq, open: false, body: JSON.stringify(item) });
  a.db.prepare("UPDATE sessions SET seq=? WHERE id=?").run(seq, owner);
}

test("moves a family with files, queue, page history, proofs and links even when old ids already exist", async () => {
  const store = new SessionStore(a.db);
  const files = new AttachmentStore(a.db);
  const attachment = {
    id: "old",
    name: "photo.png",
    size: 8,
    kind: "image" as const,
    mediaType: "image/png" as const,
  };
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  for (const id of ["old", "queued"]) {
    files.insert({ ...attachment, id, file: "photo.png", since: 1 });
    write(a.dataDir, "attachments/" + id + "/photo.png", png);
  }
  files.send(["old"], 2);
  addItem("picture", 2, { kind: "user", text: "See this", attachments: [attachment] });
  store.restoreEntry(
    session,
    { id: "next", revision: 2, at: 1, text: "queue", kind: "follow-up" },
    ["next"],
  );
  files.queue(["queued"], session, "next", 2);
  a.db
    .exec(`INSERT INTO pages (id,session_id,title,size,file,created_at,updated_at,removed,version) VALUES ('visual','first','Demo',4,'now',1,2,0,2);
    INSERT INTO page_versions(page_id,version,title,size,file,created_at) VALUES('visual',1,'Before',3,'then',1);
    INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,parent_id) VALUES('child','p','fake','Helper','done',1,2,1,'first')`);
  write(a.dataDir, "pages/now", "demo");
  write(a.dataDir, "pages/then", "old");
  addItem("page", 3, {
    kind: "page",
    page: "visual",
    title: "Demo",
    size: 4,
    version: 2,
    versions: 2,
    removed: false,
  });
  addItem("shown", 4, {
    kind: "proof",
    proof: "shown",
    title: "Picture",
    advice: "Keep it",
    state: "ready",
    shows: { kind: "picture" },
  });
  write(a.dataDir, "proofs/first/shown/picture", png);
  addItem(
    "child-msg",
    1,
    { kind: "agent", model: null, author: "Helper", text: "Finished", streaming: false },
    "child",
  );
  addItem("run", 5, {
    kind: "subagent",
    name: null,
    description: "Review",
    status: "done",
    progress: null,
    result: "Passed",
    resultCut: false,
    duration: 1,
    depth: 1,
  });
  store.linkRun(session, "run", "child");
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
  const imported = new SessionStore(b.db);
  expect(imported.session(session)?.title).toBe("Existing");
  const child = imported.runChild(id, "run")!;
  expect(child).not.toBe("child");
  expect(imported.session(child)?.parent).toBe(id);
  expect(imported.item(child, "child-msg")?.body).toContain("Finished");
  expect(imported.entryText(id, "next")).toBe("queue");
  expect(imported.queue(id)).toMatchObject([{ id: "next", revision: 2, kind: "held" }]);
  expect(new AttachmentStore(b.db).ofEntry(id, "next")).toMatchObject([{ name: "photo.png" }]);
  const item = timelineItemSchema.parse(JSON.parse(imported.item(id, "picture")!.body));
  if (item.kind !== "user") throw new Error();
  const picture = item.attachments![0].id;
  expect(picture).not.toBe("old");
  expect(readFileSync(join(b.dataDir, "attachments", picture, "photo.png"))).toEqual(png);
  expect(readFileSync(join(b.dataDir, "proofs", id, "shown/picture"))).toEqual(png);
  const page = b.db.prepare("SELECT * FROM pages WHERE session_id=?").get(id)!;
  expect(page.id).not.toBe("visual");
  expect(imported.item(id, "page")?.body).toContain(page.id);
  expect(readFileSync(join(b.dataDir, "pages", String(page.file)), "utf8")).toBe("demo");
  const prior = b.db.prepare("SELECT * FROM page_versions WHERE page_id=?").get(page.id)!;
  expect(readFileSync(join(b.dataDir, "pages", String(prior.file)), "utf8")).toBe("old");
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

test("a folder outside Git takes only the conversation and never creates a worktree", async () => {
  const plain = join(root, "plain");
  mkdirSync(plain);
  b.projectFolder = () => plain;
  b.db.prepare("UPDATE projects SET path=?").run(plain);
  const run = b.git;
  b.git = (cmd) => run({ ...cmd, args: ["--git-dir=" + join(plain, ".git"), ...cmd.args] });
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
  a.db.exec(`INSERT INTO side_chats(id,session_id,agent,created) VALUES('side','first','fake',1);
    INSERT INTO guest_links(id,session,name,scope,after,lasts,suggest,made,until,secret) VALUES('guest','first','G','all',1,'hour',0,1,9000000000000,'secret');
    INSERT INTO schedules(id,definition,enabled,updated_at) VALUES('job','{"target":{"kind":"self","session":"first"}}',1,2)`);
  write(source, "big", "");
  truncateSync(join(source, "big"), 1_000_000_010);
  expect(await sender.look(session)).toMatchObject({
    stays: { sideChats: 1, guestLinks: 1, automations: 1 },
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

async function roundTrip(code = true) {
  const packed = await sender.pack(session, code, await receiver.have("p"));
  const move = offer(packed.bytes, code);
  await receiver.receive(move, packed.stream);
  const id = await receiver.finish(move.id);
  return new SessionStore(b.db).session(id)!;
}

test("only a shared root permits code, including when the sender omitted have", async () => {
  git(env, target, "remote", "remove", "origin");
  git(env, target, "switch", "--orphan", "foreign");
  write(target, "file", "unrelated");
  commitAll(env, target);
  git(env, target, "branch", "-D", "main");
  const problem = { message: "The folder there is another repository.", name: "MoveProblem" };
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

test.each(["missing", "unknown"])("uses local HEAD when the remote default is %s", async (kind) => {
  if (kind === "missing") git(env, target, "remote", "remove", "origin");
  else git(env, target, "remote", "set-head", "origin", "-d");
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
