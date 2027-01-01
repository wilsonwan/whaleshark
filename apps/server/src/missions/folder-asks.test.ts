import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { missionLimits } from "@whaleshark/protocol";
import { PatientDatabase, refuseWhenFull } from "../full-disk.ts";
import { MethodError } from "../method-error.ts";
import { migrations } from "../migrations.ts";
import { askText } from "./folder-asks.ts";
import { FolderStore } from "./folder-store.ts";
import { MissionStore } from "./store.ts";
import { fullPlan } from "./old-parts.ts";
import { roomRetryMs } from "./suggestions.ts";
import {
  addParts,
  begin,
  type Harness,
  question,
  settle,
  setup,
  writeParts,
} from "./test-missions.ts";

interface Place {
  home: string;
  /** The folder of the project. */
  shop: string;
  tea: string;
  git: string;
}

function places(): Place {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "ws-folder-asks-")));
  onTestFinished(() => rmSync(top, { recursive: true, force: true }));
  const home = join(top, "home");
  const at = (name: string) => join(home, name);
  for (const name of ["shop/pages", "work/tea notes/old", "site"])
    mkdirSync(at(name), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", at("site")]);
  return { home, shop: at("shop"), tea: at("work/tea notes"), git: at("site") };
}

function open(options: Parameters<typeof setup>[0] = {}) {
  const place = places();
  const h = setup({
    folder: place.shop,
    home: place.home,
    dataDir: join(place.home, ".whaleshark"),
    ...options,
  });
  return { h, ...place };
}

async function refused(h: Harness, chief: string, tool: string, input: object) {
  const answer = await h.call(tool, input, chief);
  if (!("error" in answer)) throw new Error(`Not refused: ${JSON.stringify(answer)}`);
  return answer.error;
}

const wanted = (title: string, ...paths: string[]) => ({ title, text: `Do ${title}`, paths });
const askFor = async (h: Harness, chief: string, input: object) =>
  (await h.result<{ ask: string }>("mission_folder", input, chief)).ask;
const get = (h: Harness, id: string) => h.ask("missions.get", { id });
const asksOf = async (h: Harness, id: string) => (await get(h, id)).asks;
const threadsOf = async (h: Harness, id: string) =>
  (await h.ask("missions.threads", { id })).threads;
const known = (h: Harness, path: string) =>
  h.db.prepare("SELECT id, trust FROM projects WHERE path=?").get(path);
const given = (h: Harness) =>
  h.db.prepare("SELECT part, project, home FROM mission_thread_folders").all();
const notices = (h: Harness, session: string) =>
  h.sessions
    .fetch({ session })
    .items.flatMap((item) => (item.kind === "notice" ? [item.text] : []));
const lines = (h: Harness, chief: string) =>
  h.sessions
    .fetch({ session: chief })
    .items.flatMap((item) =>
      item.kind === "threads" ? item.threads.map(({ title }) => `${item.act} ${title}`) : [],
    );
/** How the project stands in every list of it. */
async function shownMission(h: Harness, id: string) {
  const { entities } = await h.ask("directory.subscribe", {});
  return entities.find((one) => one.id === id)?.data;
}
const answer = async (h: Harness, id: string, ask: string, given: object) => {
  const reply = await h.request("missions.answer", { id, ask, ...given });
  await settle();
  return reply;
};
/** Waits until the agent of every thread that is said to work is there. */
const begun = async (h: Harness, id: string) => {
  await vi.waitFor(async () => {
    for (const { state, session } of await threadsOf(h, id))
      if (state === "working") h.agentOf(session!);
  }, 10_000);
  await settle();
};
const allow = async (h: Harness, id: string, ask: string, path: string, worktree?: boolean) => {
  const { error } = await answer(h, id, ask, { folder: { path, worktree } });
  expect(error).toBeUndefined();
  await begun(h, id);
};
const lastTurn = (h: Harness, session: string) => h.agentOf(session).turns.at(-1)!;
const write = async (h: Harness, session: string, text: string) => {
  await h.ask("sessions.send", { session, text });
  await settle();
};
const start = (h: Harness, chief: string, input: object) =>
  h.result<{ thread: string; session: { id: string } }>(
    "mission_start_session",
    { text: "Go", ...input },
    chief,
  );

test("the coordinator asks, and nothing starts and nothing is added", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  const ask = await askFor(h, chief, wanted("List the notes", "~/work/tea notes/"));
  expect(await asksOf(h, id)).toEqual([
    {
      id: ask,
      kind: "folder",
      text: `May the thread “List the notes” work in this folder? ${tea}`,
      choices: ["Allow once", "No"],
      blocks: true,
      part: null,
      session: null,
      item: null,
      at: expect.any(Number),
      folder: {
        title: "List the notes",
        starts: true,
        places: [{ path: tea, git: false }],
        worktree: true,
      },
    },
  ]);
  await h.end(chief, "I asked you for the folder.");
  await h.wake(60_000);
  expect((await get(h, id)).parts).toEqual([]);
  expect(await threadsOf(h, id)).toEqual([]);
  expect(known(h, tea)).toBeUndefined();
  expect(await shownMission(h, id)).toMatchObject({ needsYou: 1, total: 0 });
});

test("a yes starts one thread there, and the project keeps its folders", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  const before = (await get(h, id)).mission.folders;
  const ask = await askFor(h, chief, wanted("List the notes", tea));
  await h.end(chief);
  const turns = h.agentOf(chief).turns.length;
  await allow(h, id, ask, tea);

  const [thread, ...others] = await threadsOf(h, id);
  expect(others).toEqual([]);
  expect(thread).toMatchObject({ title: "List the notes", state: "working" });
  const session = thread!.session!;
  expect(h.data(session)).toMatchObject({ project: known(h, tea)!.id, startedBy: chief });
  expect(h.data(session).worktree).toBeNull();
  expect(known(h, tea)).toMatchObject({ trust: "ask" });
  expect(h.chat(session)).toMatchObject([{ text: "Do List the notes", from: { session: chief } }]);
  await vi.waitFor(() =>
    expect(notices(h, session)).toEqual([`You let this thread work in ${tea}.`]),
  );
  const after = await get(h, id);
  expect(after.mission.folders).toEqual(before);
  expect(after.asks).toEqual([]);
  expect(lines(h, chief)).toEqual(["started List the notes"]);
  expect(h.agentOf(chief).turns).toHaveLength(turns);

  await write(h, chief, "Hello");
  expect(lastTurn(h, chief)).toMatch(/The person started: “List the notes” \(part /);
});

test("the coordinator is told how to ask, and a thread how to say what it needs", async () => {
  const { h } = open();
  const { chief } = await begin(h);
  expect(h.agentOf(chief).turns[0]).toMatch(/does not have, use mission_folder/);
  const { session } = await start(h, chief, { title: "Pages" });
  expect(h.agentOf(session.id).turns[0]).toMatch(/If you need a folder beyond your own/);
  expect(h.agentOf(session.id).turns[0]).not.toMatch(/The person lets this thread work here too/);
});

test("what the tool refuses, and what it says to do instead", async () => {
  const { h, home, shop, tea } = open();
  const { id, chief } = await begin(h);
  const [planned] = await addParts(h, chief, "Planned");
  const ask = (input: object) => refused(h, chief, "mission_folder", input);
  const long = join(tea, "a".repeat(150), "b".repeat(150));
  mkdirSync(long, { recursive: true });
  execFileSync("touch", [join(home, "notes.txt")]);
  const locked = join(home, "locked");
  mkdirSync(locked, { mode: 0 });
  onTestFinished(() => chmodSync(locked, 0o700));
  symlinkSync(join(shop, "pages"), join(home, "link"));
  const cases: [string, RegExp][] = [
    ["~/gone", /gone does not exist\. Ask the person for the full path/],
    ["~/notes.txt", /notes\.txt is not a folder/],
    ...(process.getuid?.() ? [["~/locked", /You cannot list the folder/] as [string, RegExp]] : []),
    ["/", /\/ holds everything of the person\. Ask them which folder inside/],
    ["~/", /home holds everything of the person/],
    [join(home, ".."), /holds everything of the person/],
    [shop, /The project has the folder .* already, so no question is needed/],
    ["~/link", /The project has the folder .*shop\/pages already/],
    [long, /at most 300 characters here/],
  ];
  for (const [path, words] of cases) {
    expect(await ask(wanted("One", path)), path).toMatch(words);
    expect(await ask(wanted("One", tea, path)), path).toMatch(words);
  }
  for (const input of [
    { ...wanted("One", tea), thread: planned },
    { text: "Go", paths: [tea] },
    { ...wanted("One"), paths: [] },
    wanted("One", ...Array<string>(6).fill(tea)),
    wanted("One", "work/tea notes"),
    wanted("One", "~"),
    { text: "Go", paths: [tea], thread: planned, worktree: true },
  ])
    expect(await ask(input)).toMatch(/does not fit the tool/);
  expect(await ask({ thread: "t".repeat(22), text: "Go", paths: [tea] })).toMatch(
    /has no thread with that id/,
  );
  expect(await ask({ thread: planned, text: "Go", paths: [tea] })).toMatch(/never started/);
  const { thread, session } = await start(h, chief, { title: "Pages" });
  expect(await refused(h, session.id, "mission_folder", wanted("One", tea))).toMatch(
    /^not_allowed: Only the coordinator/,
  );
  await h.end(session.id);
  await h.ask("sessions.archive", { session: session.id, archived: true });
  expect(await ask({ thread, text: "Go", paths: [tea] })).toMatch(/This thread is archived/);
  expect(await asksOf(h, id)).toEqual([]);
  expect(h.db.prepare("SELECT count(*) AS n FROM mission_folder_asks").get()).toEqual({ n: 0 });

  h.clock.advance(60_000);
  for (let index = 0; index < missionLimits.asks; index++)
    await h.result("mission_ask", { text: `Question ${index}` }, chief);
  expect(await ask(wanted("One", tea))).toMatch(/At most 50 things wait for the person/);
});

test("the same question is not asked twice, and the coordinator can take it back", async () => {
  const { h, tea, git } = open();
  const { id, chief } = await begin(h);
  const ask = await askFor(h, chief, wanted("One", tea, git));
  expect(await askFor(h, chief, wanted("One", git, `${tea}/`, git))).toBe(ask);
  expect(await askFor(h, chief, wanted("One", tea))).not.toBe(ask);
  expect(await askFor(h, chief, wanted("Two", tea, git))).not.toBe(ask);
  expect(await asksOf(h, id)).toHaveLength(3);
  await h.result("mission_ask", { close: ask }, chief);
  expect((await asksOf(h, id)).map((one) => one.id)).not.toContain(ask);
  expect(h.db.prepare("SELECT count(*) AS n FROM mission_folder_asks").get()).toEqual({ n: 2 });
  expect(await askFor(h, chief, wanted("One", tea, git))).not.toBe(ask);
});

for (const [name, no] of [
  ["the card", { folder: { path: null } }],
  ["an app that shows a question", { text: "No" }],
] as const)
  test(`a no from ${name} reaches the coordinator and leaves nothing behind`, async () => {
    const { h, tea } = open();
    const { id, chief } = await begin(h);
    const ask = await askFor(h, chief, wanted("List the notes", tea));
    await h.end(chief);
    expect((await answer(h, id, ask, no)).error).toBeUndefined();
    const last = h.chat(chief).at(-1)!;
    expect(last.text).toBe(`“May the thread “List the notes” work in this folder? ${tea}”\n\nNo`);
    expect(last).not.toHaveProperty("from");
    expect(await asksOf(h, id)).toEqual([]);
    expect(await threadsOf(h, id)).toEqual([]);
    expect(known(h, tea)).toBeUndefined();
    expect(given(h)).toEqual([]);
  });

test("the plain words of an app that shows a question", async () => {
  const { h, tea, git } = open();
  const { id, chief } = await begin(h, { maxSessions: 8 });
  const one = await askFor(h, chief, wanted("One", tea));
  await h.end(chief);
  expect((await answer(h, id, one, { text: "Allow once" })).error).toBeUndefined();
  expect(await threadsOf(h, id)).toMatchObject([{ title: "One", state: "working" }]);

  for (const text of ["allow once", "Allow once.", " Allow once", "Yes", "Allow", "Allow once\n"]) {
    const ask = await askFor(h, chief, wanted("Two", git));
    await answer(h, id, ask, { text });
    await h.end(chief);
    expect(h.chat(chief).at(-1)!.text).toBe(
      `“May the thread “Two” work in this folder? ${git}”\n\n${text}`,
    );
    expect((await asksOf(h, id)).map((open) => open.id)).toEqual([]);
  }
  const several = await askFor(h, chief, wanted("Two", git, tea));
  expect(await asksOf(h, id)).toMatchObject([
    {
      text: `In which folder may the thread “Two” work? ${git}, ${tea}`,
      choices: ["No"],
      folder: {
        places: [
          { path: git, git: true },
          { path: tea, git: false },
        ],
      },
    },
  ]);
  await answer(h, id, several, { text: "Allow once" });
  const closed = await askFor(h, chief, wanted("Two", git));
  await answer(h, id, closed, {});
  expect(await asksOf(h, id)).toEqual([]);
  expect(await threadsOf(h, id)).toHaveLength(1);
  expect(known(h, git)).toBeUndefined();
});

test("of several folders, only one that was asked for is allowed", async () => {
  const { h, home, tea, git } = open();
  const { id, chief } = await begin(h);
  const ask = await askFor(h, chief, wanted("One", git, tea));
  for (const path of [join(tea, "old"), `${tea}/`, "~/site", home])
    expect((await answer(h, id, ask, { folder: { path } })).error?.code).toBe("invalid_params");
  expect((await asksOf(h, id)).map((open) => open.id)).toEqual([ask]);
  const plain = (await h.result<{ ask: string }>("mission_ask", { text: "Red?" }, chief)).ask;
  for (const path of [tea, null])
    expect((await answer(h, id, plain, { folder: { path } })).error?.code).toBe("invalid_params");
  await allow(h, id, ask, tea);
  expect(known(h, tea)).toBeDefined();
  expect(known(h, git)).toBeUndefined();
});

test("a folder that is gone, or leads elsewhere now, is refused and stays open", async () => {
  const { h, tea, shop, git } = open();
  const { id, chief } = await begin(h);
  const ask = await askFor(h, chief, wanted("One", tea));
  rmSync(tea, { recursive: true });
  expect((await answer(h, id, ask, { folder: { path: tea } })).error).toEqual({
    code: "not_found",
    message: `The folder ${tea} does not exist, so no thread can work there now.`,
  });
  symlinkSync(git, tea);
  expect((await answer(h, id, ask, { text: "Allow once" })).error).toEqual({
    code: "not_found",
    message: `${tea} leads to another folder now, which nobody asked for.`,
  });
  expect((await asksOf(h, id)).map((open) => open.id)).toEqual([ask]);
  expect(await threadsOf(h, id)).toEqual([]);
  expect(h.db.prepare("SELECT path FROM projects").all()).toEqual([
    { path: shop },
    { path: "/srv/other" },
  ]);
  rmSync(tea);
  mkdirSync(tea);
  await allow(h, id, ask, tea);
  expect(await threadsOf(h, id)).toHaveLength(1);
});

test("a full plan is refused before anything is written", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  const ask = await askFor(h, chief, wanted("One", tea));
  const [first] = writeParts(h, id, fullPlan, { state: "next" });
  expect((await answer(h, id, ask, { folder: { path: tea } })).error).toEqual({
    code: "limit_reached",
    message: "This project has too many open threads. Resolve some of them first.",
  });
  expect(await asksOf(h, id)).toHaveLength(1);
  expect(known(h, tea)).toBeUndefined();
  await h.result("mission_part", { parts: [{ part: first, state: "dropped" }] }, chief);
  await allow(h, id, ask, tea);
  expect((await threadsOf(h, id)).filter(({ title }) => title === "One")).toHaveLength(1);
});

test("a full disk keeps the ask and adds no folder", async () => {
  const place = places();
  const db = new PatientDatabase(":memory:", { enableForeignKeyConstraints: true });
  for (const migration of migrations) migration.run(db);
  db.prepare("INSERT INTO projects(id,name,path,trust) VALUES('p','API',?,'trusted')").run(
    place.shop,
  );
  let free = Infinity;
  db.watchDisk({ free: () => free, log: () => {}, fail: () => {} });
  const h = setup({ db, home: place.home });
  onTestFinished(async () => {
    await h.sessions.close();
    db.close();
  });
  const { id, chief } = await begin(h);
  const ask = await askFor(h, chief, wanted("One", place.tea));
  free = 0;
  for (const given of [{ folder: { path: place.tea } }, { text: "Allow once" }])
    expect((await answer(h, id, ask, given)).error?.code).toBe("storage_full");
  expect(() =>
    refuseWhenFull({ "missions.answer": () => {} }, () => true)["missions.answer"]!(),
  ).toThrow(/disk is full/);
  expect(known(h, place.tea)).toBeUndefined();
  expect(await asksOf(h, id)).toHaveLength(1);
});

for (const restarts of [false, true])
  test(`without room a yes waits in the line (restart: ${restarts})`, async () => {
    const place = open();
    let { h } = place;
    const { tea } = place;
    const { id, chief } = await begin(h, { maxSessions: 1 });
    const busy = await start(h, chief, { title: "Busy" });
    const ask = await askFor(h, chief, wanted("One", tea));
    await allow(h, id, ask, tea);
    expect(await threadsOf(h, id)).toMatchObject([
      { title: "One", state: "queued", session: null },
      { title: "Busy", state: "working" },
    ]);
    if (restarts) h = setup({ db: h.db, folder: place.shop, home: place.home });
    await h.ask("missions.update", { id, maxSessions: 2 });
    await settle();
    await h.wake(roomRetryMs);
    await begun(h, id);
    const [one] = await threadsOf(h, id);
    expect(one).toMatchObject({ title: "One", state: "working" });
    expect(h.data(one!.session!).project).toBe(known(h, tea)!.id);
    expect(h.data(busy.session.id).project).not.toBe(known(h, tea)!.id);
    await vi.waitFor(() =>
      expect(notices(h, one!.session!)).toEqual([`You let this thread work in ${tea}.`]),
    );
  });

test("a start that fails says why, and is tried again in the same folder, also from the line", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h, { maxSessions: 1 });
  const ask = await askFor(h, chief, wanted("One", tea));
  const send = h.sessions.send.bind(h.sessions);
  let fails = true;
  vi.spyOn(h.sessions, "send").mockImplementation((params) => {
    if (fails && params.session !== chief) throw new MethodError("agent_unavailable", "Signed out");
    return send(params);
  });
  await allow(h, id, ask, tea);
  const [thread] = await threadsOf(h, id);
  expect(thread).toMatchObject({ state: "suggested", about: "Signed out.", session: null });
  fails = false;
  const other = await start(h, chief, { title: "Other" });
  await settle();
  const again = { part: thread!.id, text: "Go", folder: "tea notes" };
  expect(await h.result("mission_start_session", again, chief)).toMatchObject({ waits: true });
  await h.end(other.session.id);
  await begun(h, id);
  const started = (await threadsOf(h, id)).find(({ id }) => id === thread!.id)!;
  expect(started.state).toBe("working");
  expect(h.data(started.session!).project).toBe(known(h, tea)!.id);
});

test("two devices that answer at once start one thread", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  const ask = await askFor(h, chief, wanted("One", tea));
  await h.end(chief);
  const press = (method: object) => answer(h, id, ask, method);
  const replies = await Promise.all([
    press({ folder: { path: tea } }),
    press({ folder: { path: tea } }),
    press({ folder: { path: null } }),
  ]);
  expect(replies.filter(({ error }) => !error)).toHaveLength(1);
  expect(replies[1]!.error?.code).toMatch(/conflict|not_found/);
  expect(await threadsOf(h, id)).toHaveLength(1);
  expect(h.chat(chief).filter(({ text }) => text.endsWith("No"))).toEqual([]);
  expect((await press({ folder: { path: tea } })).error?.code).toBe("not_found");
});

test("the folder is for this one thread, also for its next session", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h, { maxSessions: 8 });
  const ask = await askFor(h, chief, wanted("One", tea));
  await allow(h, id, ask, tea);
  const folder = String(known(h, tea)!.id);
  const [one] = await threadsOf(h, id);
  const no = /no folder with that name, path or id/;
  expect(
    await refused(h, chief, "mission_start_session", { title: "Two", text: "Go", folder }),
  ).toMatch(no);
  const [planned] = await addParts(h, chief, "Three");
  expect(
    await refused(h, chief, "mission_start_session", { part: planned, text: "Go", folder }),
  ).toMatch(no);
  const suggestion = { title: "Four", about: "A", text: "Go", folder };
  for (const thread of [undefined, planned])
    expect(
      await refused(h, chief, "mission_suggest", { threads: [{ ...suggestion, thread }] }),
    ).toMatch(no);
  const other = await start(h, chief, { title: "Two" });
  expect(h.data(other.session.id).project).toBe("p");

  await h.end(one!.session!);
  const again = await start(h, chief, { part: one!.id });
  await begun(h, id);
  expect(h.data(again.session.id).project).toBe(folder);
  expect(h.agentOf(again.session.id).turns[0]).toContain(
    `The person lets this thread work here too. Folders:\n- tea notes: ${tea} (id ${folder})`,
  );
  await h.end(again.session.id);
  const elsewhere = await start(h, chief, { part: one!.id, folder: "p" });
  expect(h.data(elsewhere.session.id).project).toBe("p");
  expect(h.db.prepare("SELECT path FROM projects WHERE removed_at IS NULL").all()).toHaveLength(3);
  let last = elsewhere.session.id;
  for (const named of [tea, "Tea notes"]) {
    await begun(h, id);
    await h.end(last);
    last = (await start(h, chief, { part: one!.id, folder: named })).session.id;
    expect(h.data(last).project).toBe(folder);
    await h.ask("missions.update", { id, folders: ["p", folder] });
  }
});

test("a thread that exists gets one more folder and goes on", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h, { maxSessions: 1 });
  const { thread, session } = await start(h, chief, { title: "Pages" });
  const input = { thread, text: "Read the notes too.", paths: [tea] };
  const ask = await askFor(h, chief, input);
  expect(await askFor(h, chief, input)).toBe(ask);
  expect(await asksOf(h, id)).toMatchObject([
    {
      text: `May the thread “Pages” also work in this folder? ${tea}`,
      part: thread,
      folder: { title: "Pages", starts: false, worktree: false },
    },
  ]);
  expect(await threadsOf(h, id)).toMatchObject([{ state: "waiting" }]);
  await h.ask("sessions.rename", { session: session.id, title: "The pages" });
  expect(await asksOf(h, id)).toMatchObject([{ folder: { title: "The pages" } }]);
  await h.end(session.id);
  await h.result("mission_resolve", { threads: [thread], resolved: true }, chief);

  await allow(h, id, ask, tea);
  expect(h.chat(session.id).at(-1)).toMatchObject({
    text: `The person allows this thread to work in ${tea} too.\n\nRead the notes too.`,
    from: { session: chief },
  });
  expect(notices(h, session.id)).toContain(`You let this thread work in ${tea}.`);
  expect(await threadsOf(h, id)).toMatchObject([{ id: thread, state: "working" }]);
  expect(h.data(session.id).project).toBe("p");
  expect(lines(h, chief)).toEqual(["started Pages", "sent The pages"]);
  expect(await refused(h, chief, "mission_folder", input)).toMatch(
    /let this thread work in .* before, so no question is needed/,
  );
  expect(
    await refused(h, chief, "mission_folder", { ...input, paths: [join(tea, "old")] }),
  ).toMatch(/before, so no question is needed/);

  await h.end(session.id);
  const next = await start(h, chief, { part: thread });
  expect(h.data(next.session.id).project).toBe("p");
  expect(h.agentOf(next.session.id).turns[0]).toContain(`- tea notes: ${tea}`);
  await h.end(next.session.id);
  const there = await start(h, chief, { part: thread, folder: known(h, tea)!.id });
  expect(h.data(there.session.id).project).toBe(known(h, tea)!.id);
});

test("a yes for a thread at work goes beyond the limit, and waits for its turn", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h, { maxSessions: 1 });
  const one = await start(h, chief, { title: "One" });
  const first = await askFor(h, chief, { thread: one.thread, text: "More", paths: [tea] });
  await allow(h, id, first, tea);
  expect(h.data(one.session.id).queue?.count).toBe(1);
  await h.end(one.session.id);
  expect(h.chat(one.session.id).at(-1)!.text).toMatch(/too\.\n\nMore$/);
  const two = await askFor(h, chief, { thread: one.thread, text: "And this", paths: ["~/site"] });
  await h.end(one.session.id);
  await start(h, chief, { title: "Two" });
  expect((await answer(h, id, two, { text: "Allow once" })).error).toBeUndefined();
  expect((await threadsOf(h, id)).map(({ state }) => state)).toEqual(["working", "working"]);
});

test("a thread that left the plan keeps its folder, and can get another", async () => {
  const { h, tea, git } = open();
  const { id, chief } = await begin(h);
  await allow(h, id, await askFor(h, chief, wanted("One", tea)), tea);
  const [one] = await threadsOf(h, id);
  await h.end(one!.session!);
  await h.result("mission_resolve", { threads: [one!.id], resolved: true }, chief);
  const plan = () => new MissionStore(h.db).planIds(id);
  const leaves = async () => {
    await addParts(h, chief, "New");
    expect(plan()).not.toContain(one!.id);
    expect(given(h)).toContainEqual({ part: one!.id, project: known(h, tea)!.id, home: 1 });
  };
  writeParts(h, id, fullPlan - 1, { state: "next" });
  await leaves();
  const ask = await askFor(h, chief, { thread: one!.id, text: "This too.", paths: [git] });
  expect(await asksOf(h, id)).toMatchObject([{ folder: { title: "One" } }]);
  await allow(h, id, ask, git);
  expect(plan()).toContain(one!.id);
  expect(h.chat(one!.session!).at(-1)!.text).toMatch(/This too\.$/);
  await h.end(one!.session!);
  const next = await start(h, chief, { part: one!.id });
  expect(h.data(next.session.id).project).toBe(known(h, tea)!.id);
});

test("a thread that is gone gets no folder", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  const { thread, session } = await start(h, chief, { title: "One" });
  const ask = await askFor(h, chief, { thread, text: "More", paths: [tea] });
  await h.end(session.id);
  await h.ask("sessions.archive", { session: session.id, archived: true });
  expect((await answer(h, id, ask, { folder: { path: tea } })).error).toEqual({
    code: "not_found",
    message: "This thread is archived or no longer there.",
  });
  await h.result("mission_part", { parts: [{ part: thread, state: "dropped" }] }, chief);
  expect((await answer(h, id, ask, { text: "Allow once" })).error?.code).toBe("not_found");
  expect(known(h, tea)).toBeUndefined();
  expect((await answer(h, id, ask, { folder: { path: null } })).error).toBeUndefined();
});

test("a dropped thread takes its folder with it", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  await allow(h, id, await askFor(h, chief, wanted("One", tea)), tea);
  const [thread] = await threadsOf(h, id);
  expect(given(h)).toEqual([{ part: thread!.id, project: known(h, tea)!.id, home: 1 }]);
  await h.end(thread!.session!);
  await h.result("mission_part", { parts: [{ part: thread!.id, state: "dropped" }] }, chief);
  expect(given(h)).toEqual([]);
});

test("a session that was moved in gets a folder like any thread, and loses it when it is taken out", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  const { session } = h.sessions.start({ project: "p", agent: "test", mode: "ask" });
  await write(h, session.id, "Make a basket");
  await h.end(session.id);
  const join = () => h.ask("missions.addSession", { id, session: session.id });
  const { thread } = await join();
  await allow(h, id, await askFor(h, chief, { thread, text: "Read.", paths: [tea] }), tea);
  expect(h.chat(session.id).at(-1)!.text).toMatch(/Read\.$/);
  expect(given(h)).toEqual([{ part: thread, project: known(h, tea)!.id, home: 0 }]);
  await h.ask("missions.takeOut", { id, thread });
  expect(given(h)).toEqual([]);
  expect(await join()).toEqual({ thread });
  expect(given(h)).toEqual([]);
  expect(await askFor(h, chief, { thread, text: "Read.", paths: [tea] })).toBeTruthy();
});

test("a paused or archived project takes no answer", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  const ask = await askFor(h, chief, wanted("One", tea));
  await h.end(chief);
  await h.ask("missions.pause", { id, paused: true });
  for (const given of [{ folder: { path: tea } }, { folder: { path: null } }, { text: "No" }])
    expect((await answer(h, id, ask, given)).error?.code).toBe("project_paused");
  await h.ask("missions.pause", { id, paused: false });
  await h.ask("missions.archive", { id, archived: true });
  for (const given of [{ folder: { path: tea } }, { text: "Allow once" }])
    expect((await answer(h, id, ask, given)).error?.code).toBe("session_archived");
  expect(await asksOf(h, id)).toHaveLength(1);
  expect(known(h, tea)).toBeUndefined();
});

test.each(["win32", "linux", "darwin"] as const)(
  "saved folder choices reopen on %s",
  async (platform) => {
    const h = setup();
    const { id, chief } = await begin(h);
    const { ask } = await h.result<{ ask: string }>(
      "mission_ask",
      { text: "Which folder?" },
      chief,
    );
    const windows = platform === "win32";
    const paths = windows
      ? ["C:\\Code", "d:/Code", "\\\\?\\C:\\Code"]
      : ["/home/sam/code", "//home/tea", "/home/a\\b"];
    const longest = paths[0]!.padEnd(4095, "x") + "🐋";
    const places = [...paths, longest].map((path, i) => ({ path, git: i !== 1 }));
    const row = { title: "One", text: "Do One", starts: true, worktree: true, places };
    new FolderStore(h.db, platform).want(id, ask, row);
    const save = h.db.prepare("UPDATE mission_folder_asks SET wanted=?");
    const reopen = () => new FolderStore(h.db, platform).wanted(id).get(ask);
    expect(reopen()).toEqual(row);
    for (const starts of [true, false]) {
      const saved = { ...row, starts, worktree: false };
      save.run(JSON.stringify(saved));
      expect(reopen()).toEqual(saved);
    }
    for (const path of [
      windows ? "/home/sam" : "C:\\Code",
      "work",
      "C:Code",
      "\\Code",
      "~/Code",
      "~\\Code",
      "\\\\host\\share",
      "\\\\.\\C:\\Code",
      longest + "x",
    ]) {
      save.run(JSON.stringify({ ...row, places: [places[0], { path, git: false }] }));
      expect(reopen()).toBeUndefined();
    }
  },
);

test("an ask whose row is broken or missing is a question that never gives a yes", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  const row = {
    title: "One",
    starts: true,
    places: [{ path: tea, git: false }],
    worktree: true,
    text: "Do One",
  };
  const broken = [
    "{",
    "null",
    JSON.stringify({ ...row, places: [] }),
    JSON.stringify({ ...row, places: [...row.places, { path: "~\\Code", git: true }] }),
    JSON.stringify({ ...row, places: [{ path: "work", git: false }] }),
    JSON.stringify({ ...row, text: " " }),
    JSON.stringify({ ...row, starts: false }),
    null,
  ];
  for (const wants of broken) {
    const ask = await askFor(h, chief, wanted("One", tea));
    if (wants === null) h.db.prepare("DELETE FROM mission_folder_asks").run();
    else h.db.prepare("UPDATE mission_folder_asks SET wanted=?").run(wants);
    const [shown] = await asksOf(h, id);
    expect(shown).toMatchObject({ id: ask, kind: "folder", choices: ["Allow once", "No"] });
    expect(shown).not.toHaveProperty("folder");
    expect((await answer(h, id, ask, { folder: { path: tea } })).error?.code).toBe(
      "invalid_params",
    );
    expect((await answer(h, id, ask, { text: "Allow once" })).error).toBeUndefined();
    expect(await asksOf(h, id)).toEqual([]);
  }
  expect(await threadsOf(h, id)).toEqual([]);
  expect(known(h, tea)).toBeUndefined();
});

test("a row whose ask is gone counts for nothing", () => {
  const { h } = open();
  const store = new FolderStore(h.db);
  expect(store.wanted("m")).toEqual(new Map());
  expect(() => store.give("m", "p", { project: "p", isHome: true }, 1)).toThrow(/FOREIGN KEY/);
  expect(new MissionStore(h.db).asks("m")).toEqual([]);
});

for (const [name, chosen, tree] of [
  ["as proposed", undefined, true],
  ["unticked", false, false],
] as const)
  test(`a Git folder gives a worktree of its own (${name})`, async () => {
    const { h, git, tea } = open();
    execFileSync(
      "git",
      "-c user.name=T -c user.email=t@example.com -c commit.gpgsign=false commit -q --allow-empty -m One".split(
        " ",
      ),
      { cwd: git },
    );
    const { id, chief } = await begin(h);
    const ask = await askFor(h, chief, wanted("One", git));
    expect(await asksOf(h, id)).toMatchObject([
      { folder: { places: [{ path: git, git: true }], worktree: true } },
    ]);
    const trees: boolean[] = [];
    const send = h.sessions.send.bind(h.sessions);
    vi.spyOn(h.sessions, "send").mockImplementation((params) => {
      if (params.session === chief) return send(params);
      trees.push(!!h.data(params.session).worktree);
      throw new MethodError("agent_unavailable", "Signed out");
    });
    await allow(h, id, ask, git, chosen);
    await vi.waitFor(() => expect(trees).toEqual([tree]), 10_000);
    const plain = await askFor(h, chief, { ...wanted("Two", tea), worktree: false });
    await allow(h, id, plain, tea, true);
    await vi.waitFor(() => expect(trees).toEqual([tree, false]), 10_000);
  });

test("a thread that asked with a question gets the yes as its answer", async () => {
  const { h, tea } = open();
  const { id, chief } = await begin(h);
  const { thread, session } = await start(h, chief, { title: "One" });
  h.report(session.id, { type: "request", key: "q", details: question } as never);
  await settle();
  const ask = await askFor(h, chief, { thread, text: "Go on.", paths: [tea] });
  expect(h.data(session.id).state).toBe("needs-you");
  await allow(h, id, ask, tea);
  expect(h.data(session.id).state).toBe("working");
  expect(h.data(session.id).queue?.count ?? 0).toBe(0);
  expect(h.sessions.fetch({ session: session.id }).items).toContainEqual(
    expect.objectContaining({
      kind: "request",
      answers: [
        expect.objectContaining({
          written: `The person allows this thread to work in ${tea} too.\n\nGo on.`,
        }),
      ],
      answeredBy: { session: chief },
    }),
  );
  expect(given(h)).toEqual([{ part: thread, project: known(h, tea)!.id, home: 0 }]);
  expect(await asksOf(h, id)).toEqual([]);
  expect(lines(h, chief)).toEqual(["started One", "sent One"]);
});

test("the words of an ask always hold the whole path of its one folder", () => {
  const path = `/${"p".repeat(299)}`;
  const title = "t".repeat(200);
  for (const starts of [true, false]) {
    const text = askText(title, starts, [path]);
    expect(Array.from(text).length).toBeLessThanOrEqual(missionLimits.ask);
    expect(text.endsWith(`folder? ${path}`)).toBe(true);
    expect(text).toContain("t…”");
  }
  const several = askText(title, true, Array<string>(5).fill(path));
  expect(Array.from(several)).toHaveLength(missionLimits.ask);
  expect(several).toMatch(/^In which folder may the thread “t{29}…” work\? \/p+/);
  expect(askText("Tea", true, ["/a", "/b"])).toBe(
    "In which folder may the thread “Tea” work? /a, /b",
  );
});
