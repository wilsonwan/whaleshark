import { sessionMoveItems, sessionMoveItemSchema } from "@whaleshark/protocol";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ItemContent } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { fitContent } from "../item-size.ts";
import { migrations } from "../migrations.ts";
import { runMigrations } from "../migrate.ts";
import { temporaryFolder } from "../test-support.ts";
import { Conversations } from "./conversations.ts";
import { SearchIndex, searchFileName } from "./index-file.ts";
import { Searcher } from "./searcher.ts";

let folder: string;
let remove: () => Promise<void>;
let db: DatabaseSync;
let conversations: Conversations;
let index: SearchIndex;
let searcher: Searcher;

beforeEach(async () => {
  ({ path: folder, remove } = await temporaryFolder());
  const path = join(folder, "server.db");
  db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  runMigrations({ db, path, pending: migrations, from: 0, backupNote: "" });
  db.exec("INSERT INTO projects (id, name, path) VALUES ('p', 'shop-web', '/shop')");
  open();
});

afterEach(async () => {
  close();
  db.close();
  await remove();
});

function open() {
  conversations = new Conversations(join(folder, "server.db"));
  index = SearchIndex.open(join(folder, searchFileName));
  searcher = new Searcher(conversations, index);
}

function close() {
  conversations.close();
  index.close();
}

let clock = 1_700_000_000_000;

function session(id: string) {
  db.prepare(
    "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, 'p', 'fake', 'Title', 'done', 1, ?, 0)",
  ).run(id, clock);
}

function write(sessionId: string, content: ItemContent, { open: isOpen = false } = {}) {
  const seq = Number(db.prepare("SELECT seq FROM sessions WHERE id = ?").get(sessionId)?.seq) + 1;
  const item = { id: `i${seq}`, seq, rev: seq, time: ++clock, ...content };
  db.prepare(
    "INSERT INTO timeline_items (session_id, seq, id, rev, open, body) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(sessionId, seq, item.id, seq, isOpen ? 1 : 0, JSON.stringify(item));
  db.prepare("UPDATE sessions SET seq = ?, last_activity = ? WHERE id = ?").run(
    seq,
    clock,
    sessionId,
  );
  return seq;
}

function rewrite(sessionId: string, seq: number, content: ItemContent) {
  const rev = Number(db.prepare("SELECT seq FROM sessions WHERE id = ?").get(sessionId)?.seq) + 1;
  const item = { id: `i${seq}`, seq, rev, time: clock, ...content };
  db.prepare(
    "UPDATE timeline_items SET rev = ?, open = 0, body = ? WHERE session_id = ? AND seq = ?",
  ).run(rev, JSON.stringify(item), sessionId, seq);
  db.prepare("UPDATE sessions SET seq = ? WHERE id = ?").run(rev, sessionId);
}

const user = (text: string): ItemContent => ({ kind: "user", text });
const agent = (text: string, streaming = false): ItemContent => ({
  kind: "agent",
  author: "Fake",
  model: null,
  text,
  streaming,
});

const places = (query: string) =>
  searcher.find(query).places.map((place) => `${place.session}:${place.seq}`);

test("search skips old Codex marks even in an existing index, keeping other authors and examples", () => {
  const text = '::browser-complete{title="Searched timetables"}';
  const codex = { kind: "agent", author: "Codex", model: null, streaming: false, text } as const;
  for (const name of ["old", "new", "user", "other", "example"]) session(name);
  const seq = write("old", codex);
  index.put("old", seq, [{ seq, time: clock, text }]);
  write("new", codex);
  write("user", user(text));
  write("other", agent(text));
  write("example", { ...codex, text: "I wrote " + text });
  expect(places("timetables").sort()).toEqual(["example:1", "other:1", "user:1"]);
});

test("counts only matches in the requested project toward the session limit", () => {
  db.exec("INSERT INTO projects (id, name, path) VALUES ('q', 'other', '/other')");
  session("older");
  db.exec("UPDATE sessions SET project_id = 'q' WHERE id = 'older'");
  write("older", user("build"));
  for (let i = 0; i < 50; i++) {
    session(String(i));
    write(String(i), user("build"));
  }
  expect(places("build")).toHaveLength(50);
  expect(searcher.find("build", "q").places).toMatchObject([{ session: "older" }]);
});

test("skips newer texts outside the project before counting search candidates", () => {
  db.exec("INSERT INTO projects (id, name, path) VALUES ('q', 'other', '/other')");
  session("older");
  db.exec("UPDATE sessions SET project_id = 'q' WHERE id = 'older'");
  write("older", user("build"));
  session("busy");
  db.exec("UPDATE sessions SET seq = 50000 WHERE id = 'busy'");
  index.put(
    "busy",
    50_000,
    Array.from({ length: 50_000 }, (_, i) => ({ seq: i + 1, time: ++clock, text: "build" })),
  );
  expect(searcher.find("build", "q").places).toMatchObject([{ session: "older" }]);
});

const threadId = "3f2c9d51-7a8e";
const wetWindow = `The [\\[new\\] window](thread:${threadId}) is **wet**.`;

function expectOnlyTheTitle() {
  for (const query of ["window", "wet"]) {
    const lines = searcher.find(query).places.map(({ line }) => line.map(({ text }) => text));
    expect(lines.map((pieces) => pieces.join(""))).toEqual(["The [new] window is wet."]);
  }
  for (const query of [threadId, "thread"]) expect(places(query)).toEqual([]);
}

test("knows a link to a thread by its title, and not by its address", () => {
  session("a");
  write("a", agent(wetWindow));
  expectOnlyTheTitle();
});

test("shows the title also for a text that is in the index with the link", () => {
  session("a");
  const seq = write("a", agent(wetWindow));
  expect(searcher.find("window").complete).toBe(true);
  index.put("a", seq, [{ seq, time: clock, text: wetWindow }]);
  expectOnlyTheTitle();
});

test("knows the threads in a question and its answer by their titles", () => {
  session("a");
  const thread = "[Pay page](thread:one)";
  write("a", {
    kind: "request",
    request: "r",
    details: {
      kind: "question",
      questions: [
        { text: `Ship the ${thread}?`, header: null, options: [], multiple: false, written: true },
      ],
    },
    outcome: "answered",
    answers: [{ chosen: [], written: `After the ${thread} is tested` }],
  });
  expect(places("pay tested")).toEqual(["a:1"]);
  expect(places("thread")).toEqual([]);
});

const shop = "S".repeat(22);
const other = "O".repeat(22);

function mission(id: string) {
  db.prepare("INSERT INTO missions VALUES (?, '{}', 'open', NULL, 0, 0, 1, 1, NULL)").run(id);
}

function inMission(missionId: string, id: string, part: string | null = null) {
  session(id);
  db.prepare(
    "INSERT INTO mission_sessions (session, mission, part, state) VALUES (?, ?, ?, '')",
  ).run(id, missionId, part);
}

function subagent(id: string, parent: string) {
  session(id);
  db.prepare("UPDATE sessions SET parent_id = ? WHERE id = ?").run(parent, id);
}

const inShop = (query: string, project?: string) =>
  searcher
    .find(query, project, shop)
    .places.map((place) => place.session)
    .sort();

test("finds words in every session of a mission, whatever others said since", () => {
  mission(shop);
  mission(other);
  inMission(shop, "coordinator");
  inMission(shop, "earlier", "part");
  inMission(shop, "thread", "part");
  inMission(shop, "archived", "old part");
  db.exec("UPDATE sessions SET archived_at = 1 WHERE id = 'archived'");
  subagent("helper", "thread");
  subagent("helper of helper", "helper");
  inMission(other, "elsewhere", "part");
  const own = ["archived", "coordinator", "earlier", "helper", "helper of helper", "thread"];
  for (const id of [...own, "elsewhere"]) write(id, user("The price is wrong"));
  for (let i = 0; i < 60; i++) {
    session(`person ${i}`);
    write(`person ${i}`, user("The price is right"));
  }

  expect(places("price")).toHaveLength(50);
  expect(inShop("price")).toEqual(own);
  db.prepare("UPDATE missions SET archived_at = 1 WHERE id = ?").run(shop);
  expect(inShop("price")).toEqual(own);
  expect(searcher.find("price", undefined, "N".repeat(22)).places).toEqual([]);
});

test("finds only what is in both the mission and the project", () => {
  db.exec("INSERT INTO projects (id, name, path) VALUES ('q', 'other', '/other')");
  mission(shop);
  inMission(shop, "here", "one");
  inMission(shop, "there", "two");
  session("alone");
  db.exec("UPDATE sessions SET project_id = 'q' WHERE id IN ('there', 'alone')");
  for (const id of ["here", "there", "alone"]) write(id, user("price"));
  expect(inShop("price", "q")).toEqual(["there"]);
  expect(inShop("price", "nowhere")).toEqual([]);
});

test("finds the newest place of each session, newest first, archived ones too", () => {
  session("a");
  session("b");
  session("c");
  write("a", user("Fix the checkout"));
  write("b", agent("The checkout works"));
  write("a", agent("The Checkout is fixed"));
  write("c", user("Something else"));
  db.exec("UPDATE sessions SET archived_at = 1 WHERE id = 'b'");
  expect(places("check")).toEqual(["a:2", "b:1"]);
  expect(places("checkout fixed")).toEqual(["a:2"]);
  expect(places("checkout else")).toEqual([]);
  expect(places('" OR * NEAR(')).toEqual([]);
});

test("distinguishes identifiers with the same first 64 letters", () => {
  const prefix = "x".repeat(64);
  session("a");
  session("b");
  write("a", user(`${prefix}alpha`));
  write("b", user(`${prefix}beta`));
  expect([...searcher.fill()]).toHaveLength(2);
  expect(places(`${prefix}alpha`)).toEqual(["a:1"]);
  expect(places(prefix)).toEqual(["b:1", "a:1"]);
  for (let i = 0; i < 5; i++) write("a", user(`${prefix}beta`));
  expect(places(`${prefix}alpha`)).toEqual(["a:1"]);
});

test("finds an exact 64-letter word before another word in a phrase", () => {
  const prefix = "x".repeat(64);
  session("a");
  write("a", user(`${prefix}-end`));
  for (let i = 0; i < 5; i++) write("a", user(`${prefix}extra-end`));
  expect(places(`${prefix}-end`)).toEqual(["a:1"]);
});

test("checks the whole quoted word after five newer identifiers share its index key", () => {
  const prefix = "a".repeat(64);
  session("a");
  write("a", user(prefix + "É"));
  for (const suffix of "abcdf") write("a", user(prefix + suffix));
  expect(places(`"${prefix}e"`)).toEqual(["a:1"]);
  expect(places(`"${prefix}"`)).toEqual([]);
});

test("checks a quoted 64-letter word alongside a longer unquoted prefix", () => {
  const prefix = "x".repeat(64);
  session("a");
  write("a", user(`${prefix}alphaMore ${prefix}`));
  for (let i = 0; i < 5; i++) write("a", user(`${prefix}alpha ${prefix}extra`));
  expect(places(`"${prefix}"`)).toEqual(["a:1"]);
  expect(places(`"${prefix}" ${prefix}alpha`)).toEqual(["a:1"]);
  expect(places(`"${prefix}" ${prefix}beta`)).toEqual([]);
});

test("finds a phrase and a word in the same message using the existing index", () => {
  session("a");
  write("a", user("Timeout: connection lost"));
  write("a", agent("Connection lost"));
  write("a", user("Timeout"));
  write("a", agent("Lost connection after timeout"));
  write("a", user("Connection was lost after timeout"));
  write("a", agent("Connection drop after timeout"));
  for (let i = 0; i < 6; i++) write("a", agent("Connection dropped after timeout"));
  expect(places("connection drop timeout")).toEqual(["a:12"]);
  expect(places('"connection lost" timeout')).toEqual(["a:1"]);
  expect(places('timeout "" “connection lost')).toEqual(["a:1"]);
  expect(places('"connection drop" timeout')).toEqual(["a:6"]);
});

test("reads what people and agents wrote, and nothing else", () => {
  session("a");
  write("a", {
    kind: "tool",
    tool: {
      kind: "command",
      command: "echo hidden",
      output: "hidden",
      outputTruncated: false,
      exitCode: 0,
    },
    status: "done",
    duration: 1,
  });
  write("a", { kind: "thinking", text: "hidden", streaming: false });
  write("a", { kind: "user", text: "hidden", automatic: "job-ended", automaticId: "1" });
  write("a", {
    kind: "request",
    request: "r1",
    details: { kind: "secret", label: "hidden", reason: "hidden" },
    outcome: "answered",
  });
  write("a", {
    kind: "request",
    request: "r2",
    details: {
      kind: "question",
      questions: [
        { text: "Which colour?", header: null, options: [], multiple: false, written: true },
      ],
    },
    outcome: "answered",
    answers: [{ chosen: [], written: "Deep turquoise" }],
  });
  for (const line of sessionMoveItems)
    write("a", { ...sessionMoveItemSchema.parse(line), name: "hidden" });
  const thread = { id: "Qa2Ws3Ed4Rf5Tg6Yh7Uj8K", session: null, title: "hidden" };
  write("a", { kind: "threads", act: "started", threads: [thread] });
  expect(places("hidden")).toEqual([]);
  expect(places("colour")).toEqual(["a:5"]);
  expect(places("turquoise")).toEqual(["a:5"]);
});

const news = (text: string): ItemContent => ({
  kind: "user",
  text,
  news: { reported: 1, merged: 0, decided: 0 },
});

test("never finds what the server told a coordinator", () => {
  session("a");
  session("b");
  write("a", news("The thread waits for an instruction"));
  write("b", user("Follow the instruction"));
  write("b", news("The thread waits for an instruction"));
  expect(places("instruction")).toEqual(["b:1"]);
  for (const word of ["thread", "waits"]) expect(places(word)).toEqual([]);
});

test("finds a message behind many news that an earlier index holds", () => {
  session("a");
  const texts = [user("Follow the instruction"), ...Array(10).fill(news("An instruction"))];
  for (const content of texts) write("a", content);
  const stored = Array.from({ length: 11 }, (_, i) => ({
    seq: i + 1,
    time: i,
    text: "instruction",
  }));
  index.put("a", 11, stored);
  close();
  const previous = new DatabaseSync(join(folder, searchFileName));
  previous.exec("PRAGMA user_version = 3");
  previous.close();
  open();
  expect(places("instruction")).toEqual(["a:1"]);
});

test("finds what the person, the coordinator and a thread wrote to one another", () => {
  const contents: ItemContent[] = [
    user("The fern is red"),
    agent("The fern is red"),
    { kind: "user", text: "The fern is red", from: { session: "chief" } },
    { kind: "user", text: "The fern is red", forwarded: {} },
  ];
  contents.forEach((content, i) => {
    session(`s${i}`);
    write(`s${i}`, content);
  });
  expect(places("fern").sort()).toEqual(["s0:1", "s1:1", "s2:1", "s3:1"]);
});

test("takes a text when it is finished, and its later version in place of the earlier", () => {
  session("a");
  const seq = write("a", agent("half", true), { open: true });
  expect(places("half")).toEqual([]);
  rewrite("a", seq, agent("whole answer"));
  expect(places("whole")).toEqual(["a:1"]);
  rewrite("a", seq, agent("corrected answer"));
  expect(places("whole")).toEqual([]);
  expect(places("corrected")).toEqual(["a:1"]);
});

test("fills in small steps, goes on after a restart, and says when it is not complete", () => {
  for (const id of ["a", "b", "c"]) {
    session(id);
    for (let item = 0; item < 250; item++) write(id, user(`needle ${id}`));
  }
  const steps = searcher.fill();
  steps.next();
  expect([...index.sessions().keys()]).toEqual(["c"]);
  close();
  open();
  expect([...searcher.fill()].length).toBe(5);
  expect([...searcher.fill()]).toEqual([]);
  expect(searcher.find("needle")).toMatchObject({ complete: true });
  expect(places("needle")).toEqual(["c:250", "b:250", "a:250"]);
});

test("removes the words of a deleted session from the files too", () => {
  session("a");
  session("b");
  for (let item = 0; item < 450; item++) write("a", user(`xylophone${item} secretive`));
  write("b", user("kept"));
  expect(places("secretive")).toHaveLength(1);
  db.exec("DELETE FROM timeline_items WHERE session_id = 'a'; DELETE FROM sessions WHERE id = 'a'");
  searcher.fill().next();
  close();
  open();
  expect([...searcher.fill()].length).toBeGreaterThan(0);
  expect(places("secretive")).toEqual([]);
  expect(places("kept")).toEqual(["b:1"]);
  for (const end of ["", "-wal"]) {
    const bytes = readFileSync(join(folder, searchFileName + end), "latin1");
    expect(bytes).not.toContain("xylophone");
    expect(bytes).not.toContain("secretive");
  }
});

test("follows a database that went back to an earlier copy", () => {
  session("a");
  write("a", user("first"));
  write("a", user("second"));
  expect(places("second")).toEqual(["a:2"]);
  db.exec("DELETE FROM timeline_items WHERE seq = 2; UPDATE sessions SET seq = 1");
  expect(places("second")).toEqual([]);
  expect(places("first")).toEqual(["a:1"]);
});

test("makes a damaged index anew, and keeps it to its owner", () => {
  session("a");
  write("a", user("needle"));
  expect(places("needle")).toEqual(["a:1"]);
  close();
  writeFileSync(join(folder, searchFileName), "not a database at all".repeat(500));
  open();
  expect(places("needle")).toEqual(["a:1"]);
  expect(statSync(join(folder, searchFileName)).mode & 0o777).toBe(0o600);
});

test("finds words in scripts without spaces", () => {
  session("a");
  write("a", agent("明日は東京の天気がいいです。"));
  write("a", agent("ฉันกินข้าวแล้ว"));
  expect(places("天気")).toEqual(["a:1"]);
  expect(places("東")).toEqual(["a:1"]);
  expect(places("気天")).toEqual([]);
  expect(places("ข้าว")).toEqual(["a:2"]);
});

test.each([false, true])(
  "finds the end of a long stored reply with an earlier index: %s",
  (earlier) => {
    session("long");
    const text = "Opening " + "paragraph ".repeat(26400) + "finalword";
    write("long", fitContent(agent(text)).content);
    if (earlier) {
      index.put("long", 1, [{ seq: 1, time: clock, text: "Opening" }]);
      close();
      const previous = new DatabaseSync(join(folder, searchFileName));
      previous.exec("PRAGMA user_version = 2");
      previous.close();
      open();
    }
    expect([...searcher.fill()]).toHaveLength(1);
    expect(places("opening finalword")).toEqual(["long:1"]);
  },
);
