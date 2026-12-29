import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, onTestFinished, test } from "vite-plus/test";
import { createMachinesStore } from "../machines";
import type { Session } from "../sessions";
import { mergedSource } from "../sessions/merged-source";
import { currentView, getHistory, renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { useFastClock } from "../test/fast-clock";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { friends } from "../test/missions";
import { createMockSource, minute, project, session } from "../test/sessions";

beforeEach(useFastClock);

type Options = NonNullable<Parameters<typeof createMockSource>[1]>;
type Mission = NonNullable<Options["missions"]>[number];
type User = ReturnType<typeof renderApp>["user"];

const idOf = (name: string) => name.padEnd(22, "_");
const now = Date.now();
const template = friends(now).mission;

function shop(
  id: string,
  title: string,
  threads: Record<string, NonNullable<Mission["named"]>[string]>,
  fields: Partial<Mission["mission"]> = {},
  more: Partial<Mission> = {},
): Mission {
  const parts = Object.entries(threads).map(([name, thread]) => ({
    id: idOf(name),
    title: thread.title ?? name,
    detail: "",
    state: thread.state === "resolved" ? "done" : thread.session ? "working" : "next",
    note: "",
    session: thread.session ?? null,
    pullRequests: [],
    updatedAt: thread.since ?? now - minute,
  }));
  return {
    mission: { ...template.mission, id: idOf(id), title, session: `${id}-chat`, ...fields },
    parts,
    named: Object.fromEntries(Object.entries(threads).map(([name, one]) => [idOf(name), one])),
    needsYou: 0,
    ...more,
  };
}

const chatOf = (id: string, fields: Partial<Session> = {}) =>
  session(`${id}-chat`, { title: "The plan", mission: { id: idOf(id) }, ...fields } as never);
const worker = (
  id: string,
  of: string,
  part: string,
  title: string,
  fields: Partial<Session> = {},
) => session(id, { title, mission: { id: idOf(of), part: idOf(part) }, ...fields } as never);

const theNew = () =>
  shop(
    "new",
    "The new shop",
    {
      window: { title: "Fix the shop window", session: "window", state: "waiting" },
      rules: { title: "Write the shop rules", session: "rules" },
      sign: { title: "Paint the shop sign", since: now - 10 * minute },
      pages: { title: "Move the old pages", session: "pages", state: "resolved" },
    },
    {},
    { needsYou: 2 },
  );
const old = () =>
  shop(
    "old",
    "Old shop",
    { counter: { title: "Build the counter", session: "counter" } },
    { archivedAt: now - 5 * minute, icon: "", color: "teal" },
  );
const sessionsOfShops = () => [
  chatOf("new"),
  worker("window", "new", "window", "Mend a pane", { created: 2, lastActivity: now - minute }),
  worker("early", "new", "window", "The first shop window", { created: 1 }),
  worker("rules", "new", "rules", "Write the shop rules", { lastActivity: now - 60 * minute }),
  worker("pages", "new", "pages", "Move the old pages"),
  chatOf("old", { archivedAt: now }),
  worker("counter", "old", "counter", "Build the counter", { archivedAt: now }),
  session("mine", { title: "Shop for paint" }),
];

function start(options: Options = {}, sessions = sessionsOfShops()) {
  const source = createMockSource(
    { projects: [project("p1", "website")], sessions },
    { missions: [theNew(), old()], ...options },
  );
  return { ...renderApp({ source }), source };
}

async function openPalette(user: User, words?: string) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(field()));
  if (words) await user.paste(words);
  return dialog;
}

const field = () =>
  within(screen.getByRole("dialog", { name: "Command palette" })).getByRole<HTMLInputElement>(
    "combobox",
  );
const titleOf = (option: Element) => option.querySelector(".truncate")?.textContent;
const highlighted = () => {
  const option = document.querySelector("[role=option][data-highlighted]");
  return option ? titleOf(option) : undefined;
};
const labels = () =>
  screen
    .getAllByRole("group")
    .map((group) => document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent);
const rows = (group: string) => {
  const found = screen.queryByRole("group", { name: group });
  return found ? within(found).getAllByRole("option").map(titleOf) : [];
};
const row = (name: string | RegExp) => screen.getByRole("option", { name });
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const view = () => currentView(getHistory());

describe("projects and threads in the search", () => {
  test("stand between the commands and the sessions, each session once", async () => {
    const { user } = start();
    await openPalette(user, "shop");
    expect(labels().slice(0, 3)).toEqual(["Projects", "Threads", "Sessions"]);
    expect(rows("Projects")).toEqual(["The new shop", "Old shop"]);
    expect(rows("Threads")).toEqual([
      "Fix the shop window",
      "Paint the shop sign",
      "Write the shop rules",
    ]);
    expect(new Set(rows("Sessions"))).toEqual(new Set(["The first shop window", "Shop for paint"]));
    expect(within(row(/^The first shop window/)).getByText("The new shop")).toBeTruthy();
    expect(highlighted()).toBe("The new shop");
    expect(within(row(/^The new shop/)).getByText("2 for you")).toBeTruthy();
    expect(within(row(/^Old shop/)).getByText("Archived")).toBeTruthy();
    expect(row(/^Old shop/).querySelector("svg")!.style.color).toBe("var(--look-teal)");
    expect(within(row(/^Paint the shop sign/)).getByText("Suggested")).toBeTruthy();
    await user.clear(field());
    await user.paste("open settings");
    expect(labels()[0]).toBe("Commands");
    expect(highlighted()).toBe("Open settings");
  });

  test("have names that a screen reader reads in one piece", async () => {
    const { user } = start();
    await openPalette(user, "sho pai");
    const found = row(/^Paint the shop sign.*The new shop.*Suggested/);
    expect([...found.querySelectorAll("b")].map((piece) => piece.textContent)).toEqual([
      "Pai",
      "sho",
    ]);
    await user.clear(field());
    await user.paste("the new");
    expect(row(/^The new shop/).querySelectorAll("b")).toHaveLength(2);
  });

  test("a thread is found by the title of its session too, which then says why", async () => {
    const { user } = start();
    await openPalette(user, "mend");
    expect(rows("Threads")).toEqual(["Fix the shop window"]);
    expect(within(row(/^Fix the shop window/)).getByText("Mend a pane")).toBeTruthy();
    expect(rows("Sessions")).toEqual([]);
  });

  test.each<[string, object, [string, string | RegExp] | null]>([
    ["The new shop", { id: idOf("new") }, ["textbox", "Message"]],
    ["Old shop", { id: idOf("old") }, null],
    [
      "Fix the shop window",
      { id: idOf("new"), thread: idOf("window") },
      ["textbox", "Reply in the thread"],
    ],
    [
      "Paint the shop sign",
      { id: idOf("new"), thread: idOf("sign") },
      ["button", /^Back to the threads/],
    ],
    ["Build the counter", { id: idOf("old"), thread: idOf("counter") }, null],
  ])("Enter opens “%s”", async (name, expected, focused) => {
    const { user } = start();
    await openPalette(user, name);
    await waitFor(() => expect(highlighted()).toBe(name));
    await user.keyboard("{Enter}");
    await closed();
    expect(view()).toMatchObject({ kind: "mission", ...expected });
    if (focused) {
      const [role, label] = focused;
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole(role, { name: label })),
      );
    }
    expect(screen.queryByRole("option")).toBeNull();
  });

  test("more than five fold behind Show all", async () => {
    const missions = Array.from({ length: 8 }, (_, at) => shop(`s${at}`, `Shop ${at}`, {}));
    const { user } = start({ missions }, []);
    await openPalette(user, "shop");
    expect(rows("Projects")).toEqual([...[0, 1, 2, 3, 4].map((at) => `Shop ${at}`), "Show all 8"]);
    await user.click(row("Show all 8"));
    expect(rows("Projects")).toHaveLength(8);
  });

  test("the highlight stays on its row when archived sessions arrive", async () => {
    let answer = () => {};
    const waits = new Promise<undefined>((resolve) => (answer = () => resolve(undefined)));
    const { user } = start({ gate: (what) => (what === "search archived" ? waits : undefined) });
    await openPalette(user, "counter");
    expect(screen.queryByText(/^No matches/)).toBeNull();
    await user.clear(field());
    await user.paste("shop");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(highlighted()).toBe("Fix the shop window");
    await act(async () => answer());
    expect(highlighted()).toBe("Fix the shop window");
  });

  test("a server that names no threads shows them by their sessions", async () => {
    const { named: _, ...plain } = theNew();
    const { user } = start({ missions: [plain] });
    await openPalette(user, "shop rules");
    expect(rows("Threads")).toEqual(["Write the shop rules"]);
    await user.clear(field());
    await user.paste("paint");
    expect(rows("Threads")).toEqual([]);
  });

  test("a message in a chat has the name of the project as its title", async () => {
    const { user, source } = start();
    const said = (text: string) => ({ id: "said", kind: "user", text, time: now }) as const;
    source.write("new-chat", said("Order the lanterns"));
    source.write("rules", said("No lanterns here"));
    await openPalette(user, "lanterns");
    await waitFor(() =>
      expect(new Set(rows("In conversations"))).toEqual(
        new Set(["The new shop", "Write the shop rules"]),
      ),
    );
    expect(within(row(/^The new shop/)).getByText("Project")).toBeTruthy();
    expect(within(row(/^Write the shop rules/)).getByText("The new shop")).toBeTruthy();
  });
});

describe("with several computers", () => {
  async function onForge() {
    const list = [
      localSummary(),
      sshSummary(forgeId, "Forge", undefined, { serverId: "22222222-0000-4000-8000-000000000000" }),
    ];
    const machines = fakeMachines(list);
    const store = createMachinesStore(machines.part);
    const here = createMockSource({ projects: [project("p1")], sessions: [] });
    const { sample, mission } = friends();
    const there = createMockSource(sample, { missions: [{ ...mission, named: {} }] });
    const source = mergedSource(store, (one) => (one.id === forgeId ? there : here));
    const stop = store.start();
    onTestFinished(() => {
      stop();
      source.close();
    });
    const app = renderApp({ source: source.root });
    await machinesConnected(source.root, 2);
    return app;
  }

  test("a row says its computer, and a thread there opens", async () => {
    const { user } = await onForge();
    await openPalette(user, "first release");
    expect(row(/^First release for friends.*Forge/)).toBeTruthy();
    await user.clear(field());
    await user.paste("windows installer");
    await user.keyboard("{Enter}");
    await closed();
    expect(view()).toEqual({ kind: "session", id: `${forgeId}/windows` });
  });
});
