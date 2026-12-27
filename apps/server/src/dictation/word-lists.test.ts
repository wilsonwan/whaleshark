import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vite-plus/test";
import { followedLists, wordListTermSchema } from "@whaleshark/protocol";
import { setupConnection } from "../test-connection.ts";
import { migrations } from "../migrations.ts";
import { openStorage } from "../storage.ts";
import {
  begin,
  closeDictations,
  setup,
  speech,
  temporaryFolder,
  until,
} from "./dictate-support.ts";
import { vocabulary } from "./correction.ts";
import { SavedSettings } from "../saved-settings/index.ts";
import { WordLists } from "./word-lists.ts";

afterEach(closeDictations);

function project(db: DatabaseSync) {
  db.exec("INSERT INTO projects (id,name,path) VALUES ('p','Example','/project')");
}

test("migration 16 backs up the previous database, preserves data and indexes both kinds of list", async () => {
  const options = {
    dataDir: temporaryFolder(),
    uid: process.getuid!(),
    stopRequested: () => false,
  };
  const previous = await openStorage({ ...options, migrations: migrations.slice(0, 15) });
  project(previous.db);
  previous.db.exec(`
    INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq)
      VALUES ('s','p','fake','First','done',1,2,1);
    INSERT INTO usage (session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write,cost_micros)
      VALUES ('s','p','fake',1,2,'small',10,20,3,4,50);
  `);
  const usage = previous.db.prepare("SELECT * FROM usage").all();
  expect(usage).toHaveLength(1);
  previous.db.close();
  const { db, backupsFolder } = await openStorage({
    ...options,
    migrations: migrations.slice(0, 16),
  });
  const backup = new DatabaseSync(join(backupsFolder, readdirSync(backupsFolder)[0]), {
    readOnly: true,
  });
  try {
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(15);
    expect(() => backup.prepare("SELECT * FROM word_list_terms")).toThrow();
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(16);
    expect(backup.prepare("SELECT * FROM usage").all()).toEqual(usage);
    expect(db.prepare("SELECT * FROM usage").all()).toEqual(usage);
    expect(db.prepare("SELECT id FROM projects").get()?.id).toBe("p");
    expect(db.prepare("PRAGMA index_list(word_list_terms)").all()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "word_list_spelling", unique: 1 }),
        expect.objectContaining({ name: "word_list_project", unique: 0 }),
      ]),
    );
    const insert = db.prepare("INSERT INTO word_list_terms VALUES (?, ?, 'ABC', 'abc', '[]', 0)");
    for (const list of [null, "p"]) {
      insert.run(String(list), list);
      expect(() => insert.run("new", list)).toThrow(/UNIQUE/);
    }
    db.exec("DELETE FROM usage; DELETE FROM sessions; DELETE FROM projects");
    expect(db.prepare("SELECT project_id FROM word_list_terms").all()).toEqual([
      { project_id: null },
    ]);
  } finally {
    backup.close();
    db.close();
  }
});

test.each(["term", "heardAs"])("the server normalises and checks %s", (field) => {
  const client = setup().connect();
  const add = (value: string) =>
    client.call("dictation.addTerm", {
      project: null,
      term: "Test",
      heardAs: [],
      [field]: field === "term" ? value : [value],
    });
  for (const [value, rule] of [
    [" ", "64"],
    ["𐐀".repeat(65), "64"],
    ["x".repeat(65), "64"],
    ["x\ud800", "Unicode"],
    ["\udc00y", "Unicode"],
    ["1 2 3 4 5", "four"],
    ["!?#", "letter"],
    ["abc\x00", "control"],
    ["\x7ft", "control"],
    ["t\u009f", "control"],
    ["abc\t", "control"],
    ["a\n", "control"],
    ["a\u2028", "line"],
    ["a\u2029", "line"],
  ]) {
    expect(add(value).error).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining(rule),
    });
  }
  for (const [value, expected] of [
    ["  A\u030a  b\u00a0 c  d  ", "Å b c d"],
    ["𐐀".repeat(64), "𐐀".repeat(64)],
    ["123", "123"],
  ]) {
    const result = wordListTermSchema.parse(add(value).result);
    expect(result[field as "term" | "heardAs"]).toEqual(field === "term" ? expected : [expected]);
    client.call("dictation.removeTerm", { id: result.id });
  }
});

test("stored heard spellings match leading, trailing and internal punctuation", () => {
  const { connect, db, clock } = setup();
  const heardAs = ["C++", ".net", "R&D"];
  const client = connect();
  client.call("dictation.addTerm", { project: null, term: "Other", heardAs });
  const entries = new WordLists(
    { db, log: () => {} },
    new SavedSettings(db, () => clock.now()),
    clock,
  ).merged();
  expect(entries[0].heardAs).toEqual(heardAs);
  expect(vocabulary(entries).correct("C++ .net R&D")).toBe("Other Other Other");
});

test.each([null, "p"])("a stale edit or deletion keeps the first spelling in %s", (list) => {
  const { connect, db } = setup();
  project(db);
  const phone = connect();
  const desktop = connect();
  const original = { term: "Minke", heardAs: ["min key"] };
  const { id } = wordListTermSchema.parse(
    phone.call("dictation.addTerm", { project: list, ...original }).result,
  );
  const read = () => desktop.call("dictation.wordList", { project: list }).result;
  expect(read()).toMatchObject({ terms: [original] });
  const heardAs = [...original.heardAs, "mink"];
  const saved = phone.call("dictation.updateTerm", { id, original, heardAs }).result;
  expect(saved).toMatchObject({ id, heardAs });
  const stale = { id, original, heardAs: [...original.heardAs, "min tea"] };
  expect(desktop.call("dictation.updateTerm", stale).error?.code).toBe("conflict");
  expect(desktop.call("dictation.removeTerm", { id, original }).error?.code).toBe("conflict");
  expect(read()).toMatchObject({ terms: [saved] });
  expect(desktop.events("dictation.wordListChanged")).toHaveLength(1);
});

test("readers follow just their lists until close and writes never log spellings", () => {
  const { connect, db, clock, logs } = setup();
  project(db);
  const a = connect(),
    b = connect(),
    writer = connect();
  for (const reader of [a, a, b])
    reader.call("dictation.wordList", { project: reader === a ? null : "p" });
  const event = "dictation.wordListChanged";
  const add = { project: null, term: "PrivateName", heardAs: "PrivateAlias" };
  const entry = wordListTermSchema.parse(writer.call("dictation.addHeardAs", add).result);
  clock.advance(1);
  expect(
    writer.call("dictation.addHeardAs", { ...add, term: "privatename", heardAs: "privatealias" })
      .result,
  ).toEqual(entry);
  expect(writer.call("dictation.updateTerm", { id: entry.id, term: entry.term }).result).toEqual(
    entry,
  );
  expect(a.events(event)).toEqual([{ project: null }]);
  expect(b.events(event)).toEqual([]);
  expect(
    writer.call("dictation.addHeardAs", { ...add, term: "privatename", heardAs: "second" }).result,
  ).toEqual({ ...entry, heardAs: ["PrivateAlias", "second"], updated: 1 });
  expect(
    writer.call("dictation.updateTerm", { id: entry.id, heardAs: ["new"] }).result,
  ).toMatchObject({ heardAs: ["new"] });
  expect(writer.call("dictation.removeTerm", { id: entry.id }).result).toEqual({});
  expect(writer.call("dictation.removeTerm", { id: entry.id }).error?.code).toBe("not_found");
  expect(a.events(event)).toHaveLength(4);
  a.connection.closed();
  expect(a.connection.subscriptions).toEqual([]);
  for (const list of [null, "p"]) writer.call("dictation.addHeardAs", { ...add, project: list });
  expect(a.events(event)).toHaveLength(4);
  expect(b.events(event)).toEqual([{ project: "p" }]);
  expect(writer.events(event)).toEqual([]);
  expect(logs.join(" ")).not.toMatch(/private(name|alias)/i);
  expect(logs).toContain("Dictation word list personal now holds 0 terms");
  expect(logs).toContain("Dictation word list p now holds 1 terms");
});

test("writes check every spelling against the same list, including partial edits", () => {
  const { connect, db } = setup();
  project(db);
  const a = connect(),
    b = connect();
  const add = (term: string, heardAs: string[] = [], list: string | null = null) =>
    b.call("dictation.addTerm", { project: list, term, heardAs });
  const { id } = wordListTermSchema.parse(
    a.call("dictation.addTerm", { project: null, term: "ABC", heardAs: ["XYZ"] }).result,
  );
  expect(add("abc").error?.code).toBe("term_exists");
  expect(add("abc", ["XYZ"], "p").error).toBeUndefined();
  for (const reply of [add("xyz"), add("Next", ["abc"]), add("Next", ["xyz"])])
    expect(reply.error?.code).toBe("heard_as_taken");
  expect(add("Next", ["NEXT"]).error?.code).toBe("invalid_params");
  for (const patch of [{ term: "xyz" }, { heardAs: ["abc"] }])
    expect(a.call("dictation.updateTerm", { id, ...patch }).error?.code).toBe("invalid_params");
  const eight = Array.from({ length: 8 }, (_, i) => String(i));
  expect(add("Next", eight).error).toBeUndefined();
  expect(
    a.call("dictation.addHeardAs", { project: null, term: "next", heardAs: "9" }).error?.code,
  ).toBe("invalid_params");
  expect(add("More", [...eight, "9"]).error?.code).toBe("invalid_params");
  expect(a.call("dictation.updateTerm", { id, term: "next" }).error?.code).toBe("term_exists");
  expect(a.call("dictation.updateTerm", { id, heardAs: ["0"] }).error?.code).toBe("heard_as_taken");
  expect(a.call("dictation.updateTerm", { id, term: "New" }).result).toMatchObject({
    id: expect.not.stringMatching(id),
    term: "New",
    heardAs: ["XYZ"],
  });
  expect(a.call("dictation.updateTerm", { id: "absent", term: "test" }).error?.code).toBe(
    "not_found",
  );
  for (const method of ["wordList", "begin", "addTerm", "addHeardAs"])
    expect(
      a.call("dictation." + method, {
        project: "missing",
        term: "a",
        heardAs: method === "addHeardAs" ? "b" : [],
      }).error?.code,
    ).toBe("not_found");
});

test("each list holds 500 entries, merged newest first with project priority", () => {
  const { connect, db, clock } = setup();
  project(db);
  const client = connect();
  const saved = new SavedSettings(db, () => clock.now());
  const lists = new WordLists({ db, log: () => {} }, saved, clock);
  const personal = Array.from({ length: 499 }, (_, i) => {
    clock.advance(1);
    const heardAs = i === 0 ? ["shared", "p1", "other"] : [];
    return { id: `home-${i}`, term: `home${i}`, heardAs, updated: clock.now() };
  });
  const partOf = (term: string) => createHash("sha256").update(term).digest("hex").slice(0, 32);
  saved.change(followedLists.words, new Map(personal.map((entry) => [partOf(entry.term), entry])));
  clock.advance(1);
  lists.write({ project: null, term: "home499", heardAs: [] });
  for (let i = 0; i < 500; i++) {
    clock.advance(1);
    lists.write({ project: "p", term: `p${i}`, heardAs: i === 0 ? ["shared"] : [] });
  }
  for (const list of [null, "p"])
    expect(
      client.call("dictation.addTerm", { project: list, term: "extra", heardAs: [] }).error?.code,
    ).toBe("word_list_full");
  const merged = lists.merged("p");
  expect(merged).toHaveLength(1000);
  expect(merged[0].term).toBe("p499");
  expect(merged[499].heardAs).toEqual(["shared"]);
  expect(merged[500].term).toBe("home499");
  expect(merged[999].heardAs).toEqual(["other"]);
  expect(lists.merged()).toHaveLength(500);
  lists.write({ id: merged[0].id, term: "HOME499" });
  expect(lists.merged("p")).toHaveLength(999);
  expect(lists.merged("p").some((entry) => entry.term === "home499")).toBe(false);
});

test.each([false, true])("the loaded model reports word list support %s", async (supported) => {
  const { connect, db } = setup({
    scripts: [{ name: "words", supported }],
    model: supported ? "small" : "live",
  });
  project(db);
  const client = connect();
  const terms = Array.from({ length: 101 }, (_, i) => "A" + i);
  for (const term of terms)
    client.call("dictation.addTerm", { project: null, term, heardAs: ["zz" + term] });
  client.call("dictation.addTerm", { project: "p", term: "first", heardAs: [] });
  const recording = begin(client, "p");
  db.exec("DELETE FROM projects");
  recording.send(speech(1000));
  recording.finish();
  await recording.untilEnded();
  expect(recording.pieces()).toEqual([
    JSON.stringify(supported ? ["first", ...terms.reverse().slice(0, 99)] : []),
  ]);
});

test("live previews keep the heard spelling until the piece is final", async () => {
  const client = setup({ scripts: [{ name: "stream" }], model: "live" }).connect();
  client.call("dictation.addTerm", { project: null, term: "milliseconds", heardAs: ["ms"] });
  const recording = begin(client);
  recording.send(speech(1000));
  await until(() => expect(recording.previews().length).toBeGreaterThan(0));
  recording.finish();
  await recording.untilEnded();
  expect(recording.previews()[0].committed).toMatch(/^\d+ ms$/);
  expect(recording.pieces()).toEqual(["piece 1: 1000 milliseconds"]);
});

test.each(["gpu", "cpu"] as const)(
  "a failed %s transcription reports only the kind of failure",
  async (device) => {
    const { connect, logs, dataDir, dictation } = setup({
      device,
      scripts: [{ name: "words", supported: true, fail: true }],
    });
    const client = connect();
    client.call("dictation.addTerm", { project: null, term: "PrivateName", heardAs: [] });
    const recording = begin(client);
    recording.send(speech(1000));
    recording.finish();
    const ended = await recording.untilEnded();
    expect(logs.join(" ")).not.toMatch(/PrivateName|Could not encode/);
    expect(ended).toMatchObject({
      reason: "failed",
      message: "The speech engine could not transcribe the audio",
    });
    expect(logs.join(" ")).toContain(ended.message);
    if (device === "gpu") {
      const failure = readFileSync(join(dataDir, "dictation", "gpu.json"), "utf8");
      expect(failure).not.toMatch(/PrivateName|Could not encode/);
      expect(failure).toContain(ended.message);
      expect(dictation.state().using).toBe("cpu");
    }
  },
);

test("the echo passes through the snapshot taken at begin", async () => {
  const { connect, logs } = setup();
  const client = connect();
  const { id } = wordListTermSchema.parse(
    client.call("dictation.addTerm", { project: null, term: "Whaleshark", heardAs: ["piece"] })
      .result,
  );
  for (const expected of ["Whaleshark", "Later"]) {
    const recording = begin(client);
    client.call("dictation.updateTerm", { id, term: "Later" });
    recording.send(speech(2000));
    recording.finish();
    await recording.untilEnded();
    expect(recording.pieces()[0]).toMatch(new RegExp("^" + expected + " [0-9]: 2000 ms$"));
  }
  expect(logs.join(" ")).not.toMatch(/Whaleshark|Later|2000 ms/);
});

test("a second connection reads committed changes newest first and a failed write sends no event", () => {
  const { db, connect, clock, logs, handlers } = setup();
  const reader = connect();
  const writer = connect();
  const add = (term: string) =>
    wordListTermSchema.parse(
      writer.call("dictation.addTerm", { project: null, term, heardAs: [] }).result,
    );
  const first = add("first");
  clock.advance(2);
  const second = add("second");
  const read = () => reader.call("dictation.wordList", { project: null }).result;
  expect(read()).toEqual({ project: null, terms: [second, first], limit: 500 });
  clock.advance(1);
  const changed = writer.call("dictation.updateTerm", { id: first.id, term: "edited" }).result;
  expect(read()).toEqual({ project: null, terms: [changed, second], limit: 500 });
  db.exec(
    "CREATE TRIGGER refuse BEFORE INSERT ON saved_settings BEGIN SELECT RAISE(ABORT, 'refused'); END",
  );

  const writes = logs.length;
  const errors: unknown[] = [];
  const failing = setupConnection({ handlers, escalate: (error) => errors.push(error) });
  failing.hello();
  failing.request(1, "dictation.addTerm", { project: null, term: "failed", heardAs: [] });
  expect(errors).toEqual([expect.objectContaining({ message: "refused" })]);
  expect(db.isTransaction).toBe(false);
  expect(logs).toHaveLength(writes);
  expect(read()).toEqual({ project: null, terms: [changed, second], limit: 500 });
  expect(reader.events("dictation.wordListChanged")).toEqual([{ project: null }]);
});

test("terms passed on begin stand for a project of another server, with this server's personal list", async () => {
  const { connect, db } = setup({ scripts: [{ name: "words", supported: true }] });
  project(db);
  const client = connect();
  client.call("dictation.addTerm", { project: null, term: "Personal", heardAs: [] });
  client.call("dictation.addTerm", { project: null, term: "Shared", heardAs: [] });
  client.call("dictation.addTerm", { project: "p", term: "Ignored", heardAs: [] });
  const terms = [
    { term: "Elsewhere", heardAs: [] },
    { term: "shared", heardAs: [] },
  ];
  const recording = begin(client, "p", undefined, { terms });
  recording.send(speech(1000));
  recording.finish();
  await recording.untilEnded();
  expect(recording.pieces()).toEqual([JSON.stringify(["Elsewhere", "shared", "Personal"])]);
});

test("older computers can send two different personal names with the same id", () => {
  const { db, clock } = setup();
  const saved = new SavedSettings(db, () => clock.now());
  const lists = new WordLists({ db, log: () => {} }, saved, clock);
  const mars = lists.write({ project: null, term: "Mars", heardAs: [] });
  const part = createHash("sha256").update("venus").digest("hex").slice(0, 32);
  saved.change(followedLists.words, new Map([[part, { ...mars, term: "Venus", updated: 1 }]]));
  const [newer, older] = lists.merged();
  expect(older.id).not.toBe(newer.id);
  expect(() => lists.remove(mars.id)).toThrow("The term does not exist");
  lists.remove(older.id);
  const reopened = new WordLists({ db, log: () => {} }, saved, clock);
  expect(reopened.merged()).toEqual([newer]);
  expect(() => reopened.remove(mars.id)).toThrow("The term does not exist");
  reopened.remove(newer.id);
  expect(reopened.merged()).toEqual([]);
});

test("project heard spellings take priority even over an exact personal spelling", () => {
  const { db, clock } = setup();
  project(db);
  const lists = new WordLists(
    { db, log: () => {} },
    new SavedSettings(db, () => clock.now()),
    clock,
  );
  lists.write({ project: null, term: "Mercury", heardAs: [] });
  lists.write({ project: "p", term: "Mercuri", heardAs: ["Mercury"] });
  const words = vocabulary(lists.merged("p"));
  expect(words.correct("Mercury mercury")).toBe("Mercuri Mercuri");
});

test("a project phrase wins over a personal word only where the phrase matches", () => {
  const { db, clock } = setup();
  const lists = new WordLists(
    { db, log: () => {} },
    new SavedSettings(db, () => clock.now()),
    clock,
  );
  lists.write({ project: null, term: "Mercury", heardAs: ["planet"] });
  const words = vocabulary(lists.withPersonal([{ term: "MercuriX", heardAs: ["Mercury X"] }]));
  expect(words.correct("Mercury X, mercury x, Mercury, planet")).toBe(
    "MercuriX, MercuriX, Mercury, Mercury",
  );
});
