import type { MissionThread } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import {
  matchingSessions,
  type MissionRow,
  type MissionThreadRow,
  type Session,
} from "../sessions";
import { project, session, sourceOf } from "../test/sessions";
import {
  findMissions,
  findWithin,
  type GivenToSearch,
  indexMissions,
  type MissionShelf,
  readWithin,
} from "./search";
import type { Thread } from "./threads";

const mission = (id: string, title: string, fields: Partial<MissionRow["data"]> = {}) =>
  ({
    id,
    seq: 1,
    data: {
      title,
      icon: "",
      state: "working",
      session: `${id}-chat`,
      done: 0,
      total: 1,
      needsYou: 0,
      newDecisions: 0,
      createdAt: 1,
      updatedAt: 100,
      archivedAt: null,
      ...fields,
    },
  }) as MissionRow;

const thread = (id: string, of: string, title: string, fields: Partial<MissionThread> = {}) =>
  ({
    id,
    seq: 1,
    mission: of,
    title,
    state: "idle",
    since: 100,
    session: null,
    about: "",
    createdAt: 1,
    ...fields,
  }) as unknown as MissionThreadRow & { id: string };

const shelf = (
  missions: MissionRow[],
  threads: (MissionThreadRow & { id: string })[] = [],
  machine = "local",
): MissionShelf => ({
  machine,
  rows: new Map(missions.map((one) => [one.id, one])),
  threads: new Map(threads.map((one) => [one.id, one])),
});

const chat = (of: string, fields: Partial<Session> = {}) =>
  session(`${of}-chat`, {
    title: "The plan",
    mission: { id: of },
    lastActivity: 100,
    ...fields,
  } as never);
const worker = (id: string, of: string, part: string, fields: Partial<Session> = {}) =>
  session(id, { mission: { id: of, part }, lastActivity: 100, ...fields } as never);

const indexOf = (
  shelves: MissionShelf[],
  sessions: Session[] = [],
  more: Partial<GivenToSearch> = {},
) =>
  indexMissions({
    shelves,
    sessions,
    folders: [{ id: "p1", name: "storefront" }],
    titlesOnly: new Set(),
    whole: (_, id) => id,
    ...more,
  });

const names = (index: ReturnType<typeof indexOf>, query: string, machine?: string) => {
  const found = findMissions(index, query, machine);
  return {
    missions: found.missions.map((one) => one.mission.name),
    threads: found.threads.map((one) => one.thread.name),
  };
};

describe("projects", () => {
  test.each([
    ["shop", true],
    ["SHOP new", true],
    ["new  shop ", true],
    ["cafe", true],
    ["CAFÉ", true],
    ["ho", true],
    ["shops", false],
    ["shop old", false],
    ["", false],
  ])("“%s” finds the name “The new shop of the Café”: %s", (query, isFound) => {
    const index = indexOf([shelf([mission("a", "The new shop of the Café")])]);
    expect(findMissions(index, query).missions).toHaveLength(isFound ? 1 : 0);
  });

  test("a link finds the one project alone, archived or on another computer too", () => {
    const id = "Qa2Ws3Ed4Rf5Tg6Yh7Uj8K";
    const index = indexOf([
      shelf([mission("a", `The new shop ${id}`)]),
      { ...shelf([mission(id, "Old shop", { archivedAt: 5 })]), machine: "attic" },
    ]);
    const link = `whaleshark://project/${id}`;
    const found = { missions: ["Old shop"], threads: [] };
    expect(names(index, link)).toEqual(found);
    expect(names(index, `${link}/`, "elsewhere")).toEqual(found);
    expect(names(index, link.toLowerCase()).missions).toEqual([]);
  });

  test("come last active first, then archived ones, the last archived first", () => {
    const index = indexOf(
      [
        shelf([
          mission("a", "Shop a", { updatedAt: 10 }),
          mission("b", "Shop b", { archivedAt: 500, updatedAt: 900 }),
          mission("c", "Shop c", { updatedAt: 20 }),
          mission("d", "Shop d", { archivedAt: 600, updatedAt: 600 }),
          mission("e", "Shop e", { updatedAt: 5 }),
          mission("g", "Shop g", { updatedAt: 20 }),
        ]),
      ],
      [worker("w", "e", "t", { lastActivity: 30 }), chat("a", { lastActivity: 10 })],
    );
    expect(names(index, "shop").missions).toEqual([
      "Shop e",
      "Shop c",
      "Shop g",
      "Shop a",
      "Shop d",
      "Shop b",
    ]);
  });

  test("are found by the branch and the links of their chat, with that as the reason", () => {
    const search = { branch: "shop/plan", links: [{ number: 42, title: "Open the doors" }] };
    const index = indexOf([shelf([mission("a", "Kites")])], [chat("a", { search })]);
    const reason = (query: string) => findMissions(index, query).missions[0]?.reason;
    expect(reason("shop/plan")).toBe("shop/plan");
    expect(reason("doors")).toBe("#42 Open the doors");
    expect(reason("#42")).toBe("#42 Open the doors");
    expect(reason("kites")).toBeUndefined();
    expect(names(index, "plan the").missions).toEqual([]);
  });

  test("an archived one has nothing for the person", () => {
    const { missions } = indexOf([
      shelf([
        mission("a", "One", { needsYou: 2 }),
        mission("b", "Two", { needsYou: 2, archivedAt: 5 }),
      ]),
    ]);
    expect([...missions.values()].map(({ needsYou }) => needsYou)).toEqual([2, 0]);
  });
});

describe("threads", () => {
  const search = { branch: "fix/window", links: [{ number: 7, title: "Broken glass" }] };
  const one = (query: string, fields: Partial<Session> = {}, more: Partial<GivenToSearch> = {}) =>
    findMissions(
      indexOf(
        [
          shelf(
            [mission("a", "The new shop")],
            [thread("t", "a", "Mend the Fenêtre", { session: "s" })],
          ),
        ],
        [worker("s", "a", "t", { title: "Repair panes", search, ...fields })],
        more,
      ),
      query,
    ).threads[0];

  test.each([
    ["fenetre", undefined],
    ["the mend", undefined],
    ["repair", "Repair panes"],
    ["window", "fix/window"],
    ["fix/window", "fix/window"],
    ["7", "#7 Broken glass"],
    ["#7", "#7 Broken glass"],
    ["glass", "#7 Broken glass"],
    ["shop mend", undefined],
    ["shop panes", "Repair panes"],
    ["storefront mend", "storefront"],
    ["shop storefront glass", "storefront"],
  ])("“%s” finds one, with the reason %s", (query, reason) => {
    expect(one(query)).toBeDefined();
    expect(one(query)!.reason).toBe(reason);
  });

  test.each(["shop", "new shop", "storefront", "shop storefront", "mend door"])(
    "“%s” finds none",
    (query) => expect(one(query)).toBeUndefined(),
  );

  test("of a computer without session search are found by their names alone", () => {
    const titles = { titlesOnly: new Set(["local"]) };
    expect(one("mend", {}, titles)).toBeDefined();
    expect(one("repair", {}, titles)).toBeDefined();
    expect(one("glass", {}, titles)).toBeUndefined();
    expect(one("7", {}, titles)).toBeUndefined();
  });

  test("come exact first, then the last active, then archived ones, at most 10", () => {
    const numbered = Array.from({ length: 12 }, (_, at) =>
      thread(`t${at}`, "a", `Row 7 of ${at}`, { since: at }),
    );
    const index = indexOf(
      [
        shelf(
          [mission("a", "Shop")],
          [
            ...numbered,
            thread("x", "a", "Number", { session: "x", since: 1 }),
            thread("y", "a", "Row 7 archived", { state: "archived", since: 900 }),
          ],
        ),
      ],
      [worker("x", "a", "x", { search: { links: [{ number: 7, title: "" }] }, lastActivity: 1 })],
    );
    const { threads } = names(index, "7");
    expect(threads.slice(0, 3)).toEqual(["Number", "Row 7 of 11", "Row 7 of 10"]);
    expect(threads).toHaveLength(10);
    expect(names(index, "archived").threads).toEqual(["Row 7 archived"]);
  });

  test("that have not started, and those of an archived project, are found", () => {
    const index = indexOf(
      [
        shelf(
          [mission("a", "Shop"), mission("b", "Old", { archivedAt: 5 })],
          [thread("t", "a", "Paint it", { state: "suggested" })],
        ),
      ],
      [worker("s", "b", "u", { title: "Paint once", archivedAt: 7 })],
    );
    const [first, second] = findMissions(index, "paint").threads.map((found) => found.thread);
    expect(first).toMatchObject({ opens: null, look: { state: "suggested" }, archivedAt: null });
    expect(second).toMatchObject({ opens: "s", look: undefined, archivedAt: 7 });
  });
});

test("each session stands once, where it belongs", () => {
  const own = sourceOf([project("p1")], []);
  const sessions = [
    chat("a", { title: "x chat" }),
    chat("a", { id: "old-chat", title: "x old chat" }),
    worker("now", "a", "t", { title: "x now", created: 1 }),
    worker("before", "a", "t", { title: "x before", created: 5 }),
    worker("first", "a", "u", { title: "x first", created: 1 }),
    worker("newest", "a", "u", { title: "x newest", created: 2 }),
    session("sub", { title: "x sub", parent: "newest" }),
    session("away", { title: "x away", startedBy: "now", startedOn: "here" } as never),
    worker("lost", "gone", "v", { title: "x lost" }),
    session("robot", { title: "x robot", automation: "nightly" }),
    session("mine", { title: "x mine" }),
  ];
  const index = indexOf(
    [shelf([mission("a", "Shop")], [thread("t", "a", "x thread", { session: "now" })])],
    sessions,
  );
  own.put({ sessions });
  const rows = matchingSessions(own.getState(), "x", Date.now(), index);
  const badges = Object.fromEntries(rows.map((row) => [row.session.id, row.badge]));
  expect(badges).toEqual({
    before: "Shop",
    first: "Shop",
    sub: "Shop",
    away: "Shop",
    lost: "Project",
    robot: "Automation",
    mine: null,
  });
  expect(new Set(findMissions(index, "x").threads.map((found) => found.thread.opens))).toEqual(
    new Set(["now", "newest"]),
  );
  expect(index.chatOf(sessions[1]!)?.name).toBe("Shop");
});

test("with one computer chosen only what is there is found", () => {
  const index = indexOf([
    shelf([mission("a", "Shop here")], [thread("t", "a", "Shop window")], "here"),
    shelf([mission("b", "Shop there")], [thread("t", "b", "Shop door")], "there"),
  ]);
  expect(names(index, "shop", "there")).toEqual({
    missions: ["Shop there"],
    threads: ["Shop door"],
  });
  expect(names(index, "shop").threads).toHaveLength(2);
});

test("inside one project the resolved threads come after the others, then the archived ones", () => {
  const index = indexOf([shelf([mission("a", "Shop")])]);
  const row = (id: string, state: Thread["state"], active: number) =>
    ({ id, title: `Row ${id}`, state, session: null, active }) as Thread;
  const known = {
    sessions: [],
    titlesOnly: new Set<string>(),
    whole: (_: string, id: string) => id,
  };
  const threads = readWithin(
    [row("a", "archived", 9), row("b", "resolved", 8), row("c", "idle", 1), row("d", "waiting", 2)],
    index.missions.get("local/a")!,
    known,
  );
  const ids = (query: string) => findWithin(threads, query).map((found) => found.thread.id);
  expect(ids("")).toEqual(["d", "c", "b", "a"]);
  expect(ids("row")).toEqual(["d", "c", "b", "a"]);
  expect(ids("row b")).toEqual(["b"]);
  expect(ids("shop")).toEqual([]);
});
