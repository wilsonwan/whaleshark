import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  missionLibraryFeature,
  missionUsageFeature,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import { MissionError, ok, type Session } from "../sessions";
import { renderApp } from "../test/app";
import { fakeTurn } from "../test/fake-turn";
import { useFastClock } from "../test/fast-clock";
import { missionId } from "../test/missions";
import {
  button,
  entry,
  featuresOf,
  focused,
  held,
  idOf,
  listPlace,
  menuOpened,
  openProject,
  reply,
  sourceOf,
  threadPlace,
  view,
} from "../test/project-threads";
import { openProjectSettings } from "./settings";
import type { Kinds, ProjectUsage } from "./usage/figures";

beforeEach(useFastClock);

type Source = ReturnType<typeof sourceOf>;
const title = "Pairing a phone";
const others = "Threads that are not in the plan any more";
const usage = () => within(screen.getByRole("dialog", { name: "Project settings" }));
const popover = () => within(screen.getByRole("dialog", { name: "Usage" }));
const fields = (input: string | number, output = 0, cacheWrite = 0, cacheRead = 0) => ({
  input,
  output,
  cacheWrite,
  cacheRead,
});
const figures = (used: Kinds) => ({
  ...used,
  turns: 1,
  reportedCostMicros: 12_345,
  estimatedCostMicros: 0,
  unpricedTokens: 0,
  cacheSavingsMicros: 0,
  cacheHitRate: null,
  priced: "reported" as const,
});
const model = (name: string, tokens?: Kinds) => ({ agent: "sample-ready", model: name, tokens });
const thread = (id: string, title: string, used: Kinds, session: string | null = id) => ({
  id: idOf(id),
  title,
  session,
  ...figures(used),
  models: [model("sample-small", used)],
});

function report(): ProjectUsage {
  return {
    totals: figures(fields("700000", 50000, 100000, 150000)),
    coordinator: {
      ...figures(fields(150000)),
      models: Array.from({ length: 8 }, (_, i) => model("Model " + i, fields("18000"))),
    },
    threads: [
      {
        ...thread("pairing", title, fields(300000, 50000, 100000, 150000)),
        models: [
          model("sample-large", fields("200000", 45000, 90000, 115000)),
          model("sample-small", fields(100000, 5000, 10000, 35000)),
        ],
      },
      thread("windows", "Windows installer", fields(130000)),
      thread("laptop", "Laptop between two networks", fields(110000)),
      thread("invite", "Invite a friend by link", fields(5000)),
      thread("guide", "First-run guide", fields(1000), null),
    ],
    others: figures(fields(4000)),
    pricesAsOf: null,
    overridden: 0,
  };
}

function empty(): ProjectUsage {
  const none = { ...figures(fields(0)), turns: 0 };
  return {
    ...report(),
    totals: none,
    coordinator: { ...none, models: [] },
    threads: [],
    others: null,
  };
}

function answer(source: Source, get: (params: Params<"missions.usage">) => Promise<ProjectUsage>) {
  const missions = source.missions!;
  const { call } = missions;
  const read = vi.fn(get);
  vi.spyOn(missions, "call").mockImplementation(((name: never, params: never) =>
    name === "missions.usage" ? read(params) : call.call(missions, name, params)) as typeof call);
  return read;
}

const openSettings = () => act(() => openProjectSettings(listPlace, { section: "usage" }));

async function settings(source = sourceOf(), data = report()) {
  const read = answer(source, async () => data);
  const app = renderApp({ source });
  openSettings();
  await usage().findByRole("table");
  return { ...app, source, read };
}

const rows = () => usage().getAllByRole("row").slice(1);
const rowNames = () =>
  usage()
    .getAllByRole("rowheader")
    .map((cell) => cell.textContent);
const cells = (at: number) =>
  within(rows()[at]!)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
const inSettings = (name: string) => usage().getByRole("button", { name });
const noThreads = "No thread has used anything yet.";

describe("what each thread used", () => {
  test("activity, the four kinds, the coordinator first, the first five and the rest", async () => {
    const source = sourceOf(({ mission }) => {
      mission.mission.pausedAt = null;
      mission.parts[0]!.pullRequests = [
        { number: 1, state: "merged" },
        { number: 7, state: "closed" },
      ];
    });
    const { user, read } = await settings(source);
    expect(read.mock.calls).toEqual([[{ id: missionId }]]);
    expect(
      usage()
        .getAllByRole("tab")
        .map((tab) => tab.textContent)
        .slice(-3),
    ).toEqual(["Places to work", "Usage", "Advanced"]);
    expect(usage().getByText("Threads done").nextElementSibling?.textContent).toBe("14");
    expect(usage().getByText("Files").nextElementSibling?.textContent).toBe("4");
    expect(usage().getByTitle("1,000,000").textContent).toBe("1M");
    expect(usage().getByRole("list", { name: "Kinds of tokens" }).textContent).toBe(
      "Input700KOutput50KCache write100KCache read150K",
    );
    expect(
      usage()
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Threads", "Made", "Tokens", "Share"]);
    expect(rowNames()).toEqual([
      "Coordinator",
      title,
      "Windows installer",
      "Laptop between two networks",
      "Invite a friend by link",
    ]);
    expect(cells(0)).toEqual(["", "150K", "15%"]);
    expect(cells(1)).toEqual(["1 file · 2 pull requests", "600K", "60%"]);
    expect(cells(4)).toEqual(["", "5K", "1%"]);
    const more = inSettings("Show 2 more");
    await user.click(more);
    expect(focused()).toBe(inSettings("Show fewer"));
    expect(rowNames().slice(-2)).toEqual(["First-run guide", others]);
    expect(cells(5)).toEqual(["", "1K", "< 1%"]);
    expect(cells(6)).toEqual(["", "4K", "< 1%"]);
    expect(usage().queryByRole("button", { name: "First-run guide" })).toBeNull();
    await user.click(more);
    expect(focused()).toBe(inSettings("Show 2 more"));
    expect(rows()).toHaveLength(5);
    expect(usage().getByText("A turn counts when it has ended.")).toBeTruthy();
  });

  test("in a narrow dialog what a thread made stands with its name", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
    try {
      await settings();
      expect(usage().queryByRole("columnheader", { name: "Made" })).toBeNull();
      expect(usage().getAllByRole("rowheader")[1]!.textContent).toBe(title + "1 file");
      expect(cells(1)).toEqual(["600K", "60%"]);
    } finally {
      width.mockRestore();
    }
  });

  test("the first reading waits 300 ms before showing shapes, and 0 has no share", async () => {
    const source = sourceOf();
    const pending = held();
    answer(source, async () => {
      await pending.wait;
      return empty();
    });
    renderApp({ source });
    openSettings();
    await act(() => fakeTurn());
    const status = usage().getByText("Reading what was used…").parentElement!;
    expect(usage().getByText("Threads done")).toBeTruthy();
    expect(usage().getByText("Files")).toBeTruthy();
    await act(() => fakeTurn(299));
    expect(status.querySelector("[aria-hidden]")).toBeNull();
    await act(() => fakeTurn(1));
    expect(status.querySelector("[aria-hidden]")).toBeTruthy();
    await act(async () => pending.release());
    await usage().findByText(noThreads);
    expect(rowNames()).toEqual(["Coordinator"]);
    expect(cells(0)).toEqual(["", "0", ""]);
    expect(document.querySelector("[data-kind=input]")).toBeNull();
  });

  test("a timeout can be tried again, the last report stays while away and is read again on return", async () => {
    const source = sourceOf();
    const read = answer(source, async () => report());
    read.mockRejectedValueOnce(new MissionError("The reading took too long.", "timed_out"));
    const { user } = renderApp({ source });
    openSettings();
    await usage().findByText("The reading took too long.");
    await user.click(inSettings("Try again"));
    await usage().findByRole("table");
    act(() => source.missions!.sync(featuresOf(null)));
    await usage().findByText(/is not connected/);
    expect(rows()).toHaveLength(5);
    expect(read).toHaveBeenCalledTimes(2);
    act(() => source.missions!.sync({ source: "sample" }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  });

  test("while away without a reading the section explains why and makes no request", async () => {
    const source = sourceOf();
    const read = answer(source, async () => report());
    renderApp({ source });
    act(() => openProjectSettings(listPlace));
    await usage().findByRole("tab", { name: "General" });
    act(() => source.missions!.sync(featuresOf(null)));
    openSettings();
    await usage().findByText(/can be read once it is back/);
    expect(read).not.toHaveBeenCalled();
  });

  test("an archived project can be read and copied, with plain names for its threads", async () => {
    const source = sourceOf(({ mission }) => {
      mission.mission.archivedAt = Date.now();
    });
    await settings(source);
    expect(rowNames()[1]).toBe(title);
    expect(usage().queryByRole("button", { name: title })).toBeNull();
    expect(inSettings("Copy the report")).toBeTruthy();
  });

  test("older servers give activity without usage, or usage without files", async () => {
    const source = sourceOf();
    const read = answer(source, async () => report());
    renderApp({ source });
    act(() => source.missions!.sync(featuresOf([missionLibraryFeature])));
    openSettings();
    await usage().findByText(/too old to say what each thread used/);
    expect(usage().getByText("Files")).toBeTruthy();
    expect(usage().getByText("Threads done")).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
    act(() => source.missions!.sync(featuresOf([missionUsageFeature])));
    await usage().findByRole("table");
    expect(usage().queryByText("Files")).toBeNull();
    expect(cells(1)[0]).toBe("");
  });

  test("a name waits for the question about unsaved words, then opens and focuses the thread", async () => {
    const { user } = await settings();
    await user.click(usage().getByRole("tab", { name: "General" }));
    const box = usage().getByRole("textbox", { name: "Rules" });
    await user.click(box);
    await user.paste("a".repeat(8010));
    await user.click(usage().getByRole("tab", { name: "Usage" }));
    await user.click(inSettings(title));
    const question = within(await screen.findByRole("dialog", { name: "Save what you wrote?" }));
    await user.click(question.getByRole("button", { name: "Keep editing" }));
    expect(usage().getByRole("table")).toBeTruthy();
    await user.click(inSettings(title));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Save what you wrote?" })).getByRole(
        "button",
        { name: "Discard" },
      ),
    );
    await waitFor(() => expect(view()).toEqual(threadPlace("pairing")));
    const field = await reply();
    await waitFor(() => expect(focused()).toBe(field));
  });
});

test("turns refresh the table at most every ten seconds and keep the focused row in place", async () => {
  const { source, read } = await settings();
  const change = (id: string, state: "working" | "done") => {
    const current = source.getState()!.sessions.find((s) => s.id === id)!;
    act(() => source.put({ sessions: [{ ...current, state } as Session] }));
  };
  const before = report();
  const next = { ...before, threads: before.threads.toReversed() };
  const wait = held();
  read.mockImplementationOnce(async () => {
    await wait.wait;
    return next;
  });
  const name = inSettings(title);
  act(() => name.focus());
  change("mine", "working");
  change("mine", "done");
  await act(() => fakeTurn(10_000));
  expect(read).toHaveBeenCalledTimes(1);
  change("laptop", "done");
  await act(() => fakeTurn());
  expect(read).toHaveBeenCalledTimes(2);
  expect(rows()[1]!.contains(name)).toBe(true);
  await act(async () => wait.release());
  expect(focused()).toBe(name);
  expect(rows()[1]!.contains(name)).toBe(true);
  act(() => inSettings("Show 2 more").focus());
  expect(rowNames()[1]).toBe("First-run guide");
  change("chat", "working");
  change("chat", "done");
  change("laptop", "working");
  change("laptop", "done");
  await act(() => fakeTurn(9_999));
  expect(read).toHaveBeenCalledTimes(2);
  await act(() => fakeTurn(1));
  expect(read).toHaveBeenCalledTimes(3);
});

test("a whole turn between renders refreshes once, and closing cancels a pending refresh", async () => {
  const { source, read, user } = await settings();
  function turn() {
    const chat = source.getState()!.sessions.find(({ id }) => id === "chat")!;
    act(() => {
      source.put({ sessions: [{ ...chat, state: "working" } as Session] });
      source.put({ sessions: [{ ...chat, state: "done" } as Session] });
    });
  }
  turn();
  await act(() => fakeTurn(10_000));
  expect(read).toHaveBeenCalledTimes(2);
  turn();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Project settings" })).toBeNull(),
  );
  await act(() => fakeTurn(10_000));
  expect(read).toHaveBeenCalledTimes(2);
});

describe("copying the report", () => {
  test("a missing name never puts a model id or path on the clipboard, even while loading", async () => {
    const source = sourceOf();
    const { listModels } = source;
    const gate = held();
    vi.spyOn(source, "listModels").mockImplementation(async (...args) => {
      await gate.wait;
      return listModels(...args);
    });
    const data = report();
    data.threads[0]!.models[1]!.model = "/home/sample/retired-model";
    data.coordinator.models = [{ ...model("former-model"), agent: "former-agent" }];
    const { user } = await settings(source, data);
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await user.click(inSettings("Copy the report"));
    const pending = copy.mock.calls[0]![0];
    expect(pending).not.toMatch(/sample-large|sample-small|\/home|retired-model|former-/);
    expect(pending).toContain("Sample agent, Unknown model: 450,000 tokens");
    await act(async () => {
      gate.release();
      await fakeTurn(2000);
    });
    await user.click(inSettings("Copy the report"));
    const listed = copy.mock.calls[1]![0];
    expect(listed).not.toMatch(/\/home|retired-model|former-/);
    expect(listed).toContain("Sample agent, Sample large: 450,000 tokens");
    expect(listed).toContain("Sample agent, Unknown model: 150,000 tokens");
    expect(listed).toContain("Unknown agent, Unknown model");
  });

  test("the full numbers and names include all rows, two models and the rest after eight", async () => {
    const data = report();
    data.threads[4]!.title = "First\u202erun guide";
    const { user } = await settings(sourceOf(), data);
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await user.click(inSettings("Copy the report"));
    const text = copy.mock.calls[0]![0];
    expect(text).toMatch(/^# First release for friends\n\n\d+ [A-Za-z]+ \d{4}/);
    expect(text).toContain("- 14 threads done\n- 4 files");
    expect(text).toContain(
      "- 1,000,000 tokens (input 700,000, output 50,000, cache write 100,000, cache read 150,000)",
    );
    expect(text).toContain("- Coordinator: 150,000 tokens, 15%");
    expect(text).toContain(
      "  - Other models: 6,000 tokens (input 6,000, output 0, cache write 0, cache read 0)",
    );
    expect(text).toContain(
      [
        "- Pairing a phone: 600,000 tokens, 60%, 1 file",
        "  - Sample agent, Sample large: 450,000 tokens (input 200,000, output 45,000, cache write 90,000, cache read 115,000)",
        "  - Sample agent, Sample small: 150,000 tokens (input 100,000, output 5,000, cache write 10,000, cache read 35,000)",
      ].join("\n"),
    );
    expect(text).toContain("First[U+202E]run guide: 1,000 tokens, < 1%");
    expect(text).toContain(others + ": 4,000 tokens, < 1%");
    expect(text).not.toMatch(
      /\u202e|sample-ready|sample-small|12,345|cost|cups.csv|friends_|pairing_/i,
    );
    expect(inSettings("Copied")).toBeTruthy();
    expect(usage().getByText("The report was copied.")).toBeTruthy();
    await act(() => fakeTurn(2000));
    expect(inSettings("Copy the report")).toBeTruthy();
    copy.mockRejectedValueOnce(new Error("Denied"));
    await user.click(inSettings("Copy the report"));
    expect(usage().getByText("The clipboard is not available.")).toBeTruthy();
  });

  test("an older server gives just the names of models and sums beyond safe integers stay exact", async () => {
    const data = empty();
    const used = fields("9007199254740993", 8, 10, 20);
    data.totals = figures(used);
    data.threads = [
      {
        ...thread("pairing", title, used),
        models: [model("sample-large"), model("sample-small")],
      },
    ];
    const { user } = await settings(sourceOf(), data);
    expect(cells(1)[2]).toBe("100%");
    expect(usage().getAllByTitle("9,007,199,254,741,031")).toHaveLength(2);
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await user.click(inSettings("Copy the report"));
    const text = copy.mock.calls[0]![0];
    expect(text).toContain("Pairing a phone: 9,007,199,254,741,031 tokens, 100%");
    expect(text).toContain("  - Sample agent, Sample large\n  - Sample agent, Sample small\n");
    expect(text).not.toContain("Other models");
  });
});

const context = { used: 80000, limit: 200000 };
const inPopover = (name: string | RegExp) => popover().getByRole("button", { name });
const settingsLink = "See the usage of the project";
const rings = () => [...document.querySelectorAll("button circle[stroke-dasharray]")];
const fill = (ring: HTMLElement) =>
  parseFloat(ring.querySelector("circle[stroke-dasharray]")!.getAttribute("stroke-dasharray")!);

function withLimits(source: Source, used: number) {
  const now = Date.now();
  const window = (
    id: string,
    percentUsed: number,
    scope: string | null = null,
    resetsAt: number | null = null,
  ) => ({ id, label: id, scope, percentUsed, resetsAt, lengthMs: null });
  const limits: Result<"usage.limits"> = {
    agents: [
      {
        agent: "sample-ready",
        state: "ok",
        readAt: now,
        message: null,
        spendReset: false,
        limits: {
          plan: "Friends plan",
          banked: null,
          windows: [
            { ...window("week", used, null, now + 3 * 86_400_000), lengthMs: 604_800_000 },
            { ...window("short", 22), lengthMs: 18_000_000 },
            window("Other model", 100, "ignored"),
            window("Expired", 99, null, now - 1),
          ],
        },
      },
    ],
  };
  vi.spyOn(source, "usageLimits").mockResolvedValue(ok(limits));
}

describe("the ring under the message box", () => {
  test("the chat uses the tightest current limit for the model, then shows the first three threads", async () => {
    const source = sourceOf();
    const read = answer(source, async () => report());
    withLimits(source, 62);
    const { user } = await openProject({ source });
    const ring = await screen.findByRole("button", { name: /^Weekly: 62% used, resets on / });
    expect(fill(ring)).toBeCloseTo(62);
    expect(read).not.toHaveBeenCalled();
    act(() => ring.focus());
    await user.keyboard("{Enter}");
    await popover().findByRole("button", { name: /^Pairing a phone/ });
    expect(read.mock.calls).toEqual([[{ id: missionId }]]);
    expect(popover().getByText("Limits of Sample agent")).toBeTruthy();
    expect(popover().getByText("Friends plan")).toBeTruthy();
    expect(popover().getByText("62% used")).toBeTruthy();
    expect(popover().getByText("22% used")).toBeTruthy();
    expect(popover().getByText("Reset time passed")).toBeTruthy();
    expect(popover().queryByText(/left$/)).toBeNull();
    expect(popover().getByText("Threads that used the most")).toBeTruthy();
    expect(popover().getByText(/share of/).textContent).toBe("share of 1M tokens");
    expect(popover().queryByText("Coordinator")).toBeNull();
    expect(popover().queryByText("Invite a friend by link")).toBeNull();
    expect(inPopover(/^Pairing a phone/).textContent).toContain("600K · 60%");
    expect(inPopover(/^Pairing a phone/).querySelector("[data-sign]")).toBeTruthy();
    await waitFor(() => expect(focused()).toBe(inPopover("See all")));
    await user.tab();
    expect(focused()).toBe(inPopover(/^Pairing a phone/));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(ring));
    await user.keyboard(" ");
    await user.click(inPopover(/^Pairing a phone/));
    expect(read).toHaveBeenCalledTimes(2);
    const field = await reply();
    await waitFor(() => expect(focused()).toBe(field));
    expect(view()).toEqual(threadPlace("pairing"));
  });

  test("the thread reads only its own row, leads to Usage and gets focus back when settings close", async () => {
    const source = sourceOf();
    const read = answer(source, async () => report());
    withLimits(source, 89);
    const { user, put } = await openProject({ source, at: threadPlace("pairing") });
    put("pairing", { context });
    const ring = within(screen.getByRole("region", { name: /^Thread/ })).getByRole("button", {
      name: /^Weekly: 89% used/,
    });
    expect(rings()).toHaveLength(2);
    expect(ring.querySelector("svg")?.classList.contains("text-appr-badge-fg")).toBe(true);
    expect(read).not.toHaveBeenCalled();
    await user.click(ring);
    await popover().findByText(title);
    expect(read.mock.calls).toEqual([[{ id: missionId, thread: idOf("pairing") }]]);
    expect(
      popover()
        .getAllByRole("heading")
        .map((one) => one.textContent),
    ).toEqual(["This thread", "Context", "Limits of Sample agent"]);
    expect(popover().getByText("share of the project")).toBeTruthy();
    expect(popover().getByText(title).parentElement?.textContent).toContain("600K · 60%");
    expect(popover().queryByRole("button", { name: /Pairing a phone/ })).toBeNull();
    expect(popover().getByText("40% used")).toBeTruthy();
    expect(popover().getByText("80,000 of 200,000 tokens")).toBeTruthy();
    expect(popover().getByText(/compacts the conversation by itself/)).toBeTruthy();
    await user.click(inPopover(settingsLink));
    await usage().findByRole("table");
    expect(usage().getByRole("tab", { name: "Usage" }).getAttribute("aria-selected")).toBe("true");
    expect(read.mock.calls[1]).toEqual([{ id: missionId }]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(ring));
    await user.click(button("Thread menu"));
    await menuOpened();
    await user.click(entry("Open as a page"));
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "pairing" }));
    expect(rings()).toHaveLength(0);
  });

  test("without limits the ring uses context, even with an older server, and hides when there is nothing to show", async () => {
    const source = sourceOf();
    vi.spyOn(source, "usageLimits").mockResolvedValue(ok({ agents: [] }));
    const read = answer(source, async () => report());
    const { user, put } = await openProject({ source, at: threadPlace("pairing") });
    expect(rings()).toHaveLength(2);
    put("pairing", { context });
    const ring = rings()
      .find(
        (circle) => circle.closest("button")?.getAttribute("aria-label") === "Context: 40% used",
      )!
      .closest("button")!;
    expect(fill(ring)).toBe(40);
    put("pairing", { context: { used: 95, limit: 100 } });
    expect(ring.getAttribute("aria-label")).toBe("Context: 95% used");
    expect(ring.querySelector("svg")?.classList.contains("text-appr-badge-fg")).toBe(true);
    act(() => source.missions!.sync(featuresOf([])));
    expect(rings()).toHaveLength(1);
    await user.click(ring);
    expect(popover().getByText("Context")).toBeTruthy();
    expect(popover().queryByText(settingsLink)).toBeNull();
    expect(popover().queryByText("This thread")).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    put("pairing", { context: null });
    expect(rings()).toHaveLength(0);
  });

  test("first read, failure, retry and an empty report leave limits available and reuse the last figures", async () => {
    const source = sourceOf();
    withLimits(source, 62);
    const first = held();
    const next = held();
    const read = answer(source, async () => report());
    read
      .mockImplementationOnce(async () => {
        await first.wait;
        throw new MissionError("The reading stopped.", "timed_out");
      })
      .mockResolvedValueOnce(empty())
      .mockImplementationOnce(async () => {
        await next.wait;
        return report();
      });
    const { user } = await openProject({ source });
    const ring = await screen.findByRole("button", { name: /^Weekly: 62% used/ });
    await user.click(ring);
    expect(popover().getByText("Reading what was used…")).toBeTruthy();
    await act(async () => first.release());
    expect(popover().getByRole("alert").textContent).toContain("The reading stopped.");
    expect(popover().getByText("62% used")).toBeTruthy();
    await user.click(inPopover("Try again"));
    await popover().findByText(noThreads);
    await user.keyboard("{Escape}");
    await user.click(ring);
    expect(read).toHaveBeenCalledTimes(3);
    expect(popover().getByText(noThreads)).toBeTruthy();
    await act(async () => next.release());
    await user.click(inPopover("See all"));
    expect(
      (await screen.findByRole("button", { name: "Limits" })).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  test("an empty ring still opens, and an unanswered choice has its own way to Limits", async () => {
    const source = sourceOf();
    await source.updateSettings({ usageSources: {} });
    vi.spyOn(source, "usageLimits").mockResolvedValue(
      ok({
        agents: [
          {
            agent: "sample-ready",
            choice: "open",
            state: "missing",
            limits: null,
            message: null,
            readAt: null,
            spendReset: false,
          },
        ],
      }),
    );
    const { user } = await openProject({ source });
    const ring = rings()[0]!.closest("button")!;
    expect(fill(ring)).toBe(0);
    expect(ring.getAttribute("aria-label")).toBe("Usage");
    await user.click(ring);
    await user.click(inPopover("Show plan limits…"));
    expect(
      (await screen.findByRole("button", { name: "Limits" })).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  test("opening again reads again and a late reply cannot replace the newer one", async () => {
    const source = sourceOf();
    withLimits(source, 62);
    const first = held();
    const read = answer(source, async () => report());
    read.mockImplementationOnce(async () => {
      await first.wait;
      return empty();
    });
    const { user } = await openProject({ source });
    const ring = await screen.findByRole("button", { name: /^Weekly: 62% used/ });
    await user.click(ring);
    await user.keyboard("{Escape}");
    await user.click(ring);
    expect(read).toHaveBeenCalledTimes(2);
    await popover().findByText(title);
    await act(async () => first.release());
    expect(popover().getByText(title)).toBeTruthy();
  });

  test("a paused project has no ring", async () => {
    const source = sourceOf();
    await source.missions!.call("missions.pause", { id: missionId, paused: true });
    await openProject({ source });
    expect(rings()).toHaveLength(0);
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  });
});
