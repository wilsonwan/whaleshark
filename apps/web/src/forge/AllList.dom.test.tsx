import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory, showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { folder } from "../sessions/mock-folders";
import { failed } from "../sessions/project-actions";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";
import { reuseAnswersMs } from "./all-reads";
import { forgetAllProjectsAnswers } from "./AllList";
import { openForge } from "./navigation";
import { createMockForgeSource } from "./mock-source";
import type { ForgeSource } from "./source";
import { showEverythingInForge } from "../test/forge";

afterEach(() => {
  forgetAllProjectsAnswers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const region = () => screen.getByRole("region", { name: "Forge" });
const settle = () => act(async () => {});
const allView = {
  kind: "forge",
  project: "",
  machine: "",
  tab: "pullRequests",
  all: "chosen",
} as const;

function setup(ids: string[], forges: Record<string, Partial<ForgeSource>> = {}) {
  const source = createMockSource({
    projects: ids.map((id) => project(id)),
    sessions: [],
    folders: { home: "/home/u", root: folder({ home: folder({ u: folder({ a: folder() }) }) }) },
  });
  const made = new Map<string, ForgeSource>();
  source.forge = (id) => {
    if (!made.has(id)) made.set(id, { ...createMockForgeSource(id), ...forges[id] });
    return made.get(id)!;
  };
  renderApp({ source });
  return { source, forge: (id: string) => source.forge(id) };
}

test("All projects lists every project's pull requests waiting for my review, newest first", async () => {
  const reads = vi.fn(createMockForgeSource("alpha").pullRequests);
  setup(["alpha", "beta", "gamma"], {
    alpha: { pullRequests: reads },
    gamma: { pullRequests: async () => failed("No remote.", "no_remote") },
  });
  await act(async () => showView(allView));
  await settle();
  expect(reads).toHaveBeenCalledExactlyOnceWith({
    limit: 30,
    filter: { state: "open", sort: "updated", review: "requested-from-me" },
  });
  const list = within(region()).getByRole("list", { name: /Pull requests/ });
  const names = within(list)
    .getAllByRole("button", { name: /^#/ })
    .map((b) => b.getAttribute("aria-label"));
  expect(names.some((n) => n?.endsWith("· alpha"))).toBe(true);
  expect(names.some((n) => n?.endsWith("· beta"))).toBe(true);
  expect(names[0]).toMatch(/review waiting/);
  expect(within(region()).getByText("Not on GitHub, so left out: gamma.")).toBeTruthy();
  await act(async () => fireEvent.click(within(region()).getByRole("button", { name: "Filters" })));
  expect(within(region()).getByRole("combobox", { name: "Show" }).textContent).toContain(
    "Needs my review",
  );
});

test("a row opens the item in its own project and back returns to All projects", async () => {
  setup(["alpha", "beta"]);
  await act(async () => showView(allView));
  await settle();
  const row = within(region()).getAllByRole("button", { name: /· beta$/ })[0]!;
  await act(async () => fireEvent.click(row));
  expect(currentView(getHistory())).toMatchObject({ kind: "forge", project: "beta" });
  expect(currentView(getHistory())).toHaveProperty("item");
});

test("the back arrow of an item opened from All projects returns to All projects", async () => {
  setup(["alpha", "beta"]);
  await act(async () => showView(allView));
  await settle();
  const row = within(region()).getAllByRole("button", { name: /· beta$/ })[0]!;
  await act(async () => fireEvent.click(row));
  await settle();
  await act(async () =>
    fireEvent.click(within(region()).getByRole("button", { name: "Show list" })),
  );
  expect(currentView(getHistory())).toMatchObject({ kind: "forge", all: "chosen", project: "" });
});

test("reads at most four projects at once and reuses an answer younger than a minute", async () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  let open = 0;
  let most = 0;
  const pending: (() => void)[] = [];
  const slow = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        pullRequests: async (p: Parameters<ForgeSource["pullRequests"]>[0]) => {
          open++;
          most = Math.max(most, open);
          await new Promise<void>((resolve) => pending.push(resolve));
          open--;
          return createMockForgeSource(id).pullRequests(p);
        },
      },
    ]),
  );
  const { forge } = setup(ids, slow);
  await act(async () => showView(allView));
  expect(within(region()).getByRole("status").textContent).toBe("Reading pull requests…");
  while (pending.length) await act(async () => pending.shift()!());
  await settle();
  while (pending.length) await act(async () => pending.shift()!());
  await settle();
  expect(most).toBe(4);
  const reads = vi.spyOn(forge("a"), "pullRequests");
  await act(async () => showView({ ...allView, tab: "issues" }));
  await act(async () => showView(allView));
  await settle();
  expect(reads).not.toHaveBeenCalled();
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + reuseAnswersMs + 1);
  await act(async () => showView({ ...allView, tab: "issues" }));
  await act(async () => showView(allView));
  while (pending.length) await act(async () => pending.shift()!());
  await settle();
  expect(reads).toHaveBeenCalledOnce();
});

test("a queued read given up by a list that went away is read anew for the list that came back", async () => {
  const ids = ["a", "b", "c", "d", "e"];
  const pending: (() => void)[] = [];
  const slow = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        pullRequests: async (p: Parameters<ForgeSource["pullRequests"]>[0]) => {
          await new Promise<void>((resolve) => pending.push(resolve));
          return createMockForgeSource(id).pullRequests(p);
        },
      },
    ]),
  );
  showEverythingInForge();
  setup(ids, slow);
  await act(async () => showView(allView));
  await act(async () => showView({ ...allView, tab: "issues" }));
  await act(async () => showView(allView));
  while (pending.length) {
    await act(async () => pending.shift()!());
    await settle();
  }
  expect(region().textContent).not.toContain("Not read.");
  expect(within(region()).getAllByRole("button", { name: /· e$/ }).length).toBeGreaterThan(0);
});

test("Load more never sends the earlier search's cursors with a newer search", async () => {
  showEverythingInForge();
  const reads = vi.fn(createMockForgeSource("alpha").pullRequests);
  setup(["alpha", "beta"], { alpha: { pullRequests: reads } });
  await act(async () => showView(allView));
  await settle();
  expect(within(region()).getByRole("button", { name: "Load more" })).toBeTruthy();
  fireEvent.change(within(region()).getByRole("textbox", { name: "Search" }), {
    target: { value: "sidebar" },
  });
  const more = within(region()).queryByRole("button", { name: "Load more" });
  if (more) await act(async () => fireEvent.click(more));
  for (const [params] of reads.mock.calls)
    if (params.cursor) expect(params.filter).not.toHaveProperty("query", "sidebar");
});

test("a project added while All projects is open is read without Refresh", async () => {
  const { source } = setup(["alpha", "beta"]);
  await act(async () => showView(allView));
  await settle();
  const added = await act(async () => source.addProject("~/a"));
  await settle();
  expect(added).toMatchObject({ ok: true, value: { name: "a" } });
  expect(within(region()).queryByRole("status")).toBeNull();
  expect(within(region()).getAllByRole("button", { name: /· a$/ }).length).toBeGreaterThan(0);
});

test("a sign-in after a signed-out answer shows Yours on Refresh", async () => {
  showEverythingInForge();
  const account = vi.fn(
    async () =>
      failed("gh is not signed in.", "forge_signed_out") as Awaited<
        ReturnType<ForgeSource["account"]>
      >,
  );
  const { forge } = setup(["alpha", "beta"], { alpha: { account }, beta: { account } });
  await act(async () => showView(allView));
  await settle();
  expect(within(region()).queryByRole("heading", { name: /^Yours/ })).toBeNull();
  account.mockImplementation(() => createMockForgeSource("alpha").account({}));
  await act(async () => fireEvent.click(within(region()).getByRole("button", { name: "Refresh" })));
  await settle();
  expect(account.mock.calls.length).toBeGreaterThan(1);
  expect(forge("alpha")).toBeTruthy();
  expect(within(region()).getByRole("heading", { name: /^Yours/ })).toBeTruthy();
});

test("a signed-out connection shows once with Copy command and Check again", async () => {
  let signedIn = false;
  setup(["alpha", "beta"], {
    alpha: {
      pullRequests: async (p) =>
        signedIn
          ? createMockForgeSource("alpha").pullRequests(p)
          : failed("Signed out.", "forge_signed_out"),
    },
    beta: { pullRequests: async () => failed("Signed out.", "forge_signed_out") },
  });
  await act(async () => showView(allView));
  await settle();
  const alerts = within(region()).getAllByRole("alert");
  expect(alerts.filter((a) => a.textContent?.includes("not signed in"))).toHaveLength(1);
  expect(within(region()).getByRole("button", { name: "Copy command" })).toBeTruthy();
  signedIn = true;
  await act(async () =>
    fireEvent.click(within(region()).getByRole("button", { name: "Check again" })),
  );
  await settle();
  expect(within(region()).getAllByRole("button", { name: /· alpha$/ }).length).toBeGreaterThan(0);
});

test("when GitHub's limit is reached the connection is not asked again for a minute", async () => {
  const limited = vi.fn<ForgeSource["pullRequests"]>(async () =>
    failed("Limit used up until 12:00.", "forge_rate_limited"),
  );
  const other = vi.fn(createMockForgeSource("beta").pullRequests);
  setup(["alpha", "beta"], { alpha: { pullRequests: limited }, beta: { pullRequests: other } });
  await act(async () => showView(allView));
  await settle();
  expect(within(region()).getByRole("alert").textContent).toBe("Limit used up until 12:00.");
  expect(runCommand(commandById("forge.refresh"))).toBe(true);
  await settle();
  expect(limited).toHaveBeenCalledOnce();
  expect(other).toHaveBeenCalledOnce();
  expect(within(region()).getByRole("alert").textContent).toContain("rate limit");
});

test("an empty Needs my review offers Show everything", async () => {
  setup(["alpha", "beta"], {
    alpha: {
      pullRequests: async (p) =>
        createMockForgeSource("alpha").pullRequests({
          ...p,
          filter: { ...p.filter, query: p.filter?.review ? "nothing matches" : undefined },
        }),
    },
    beta: {
      pullRequests: async (p) =>
        createMockForgeSource("beta").pullRequests({
          ...p,
          filter: { ...p.filter, query: p.filter?.review ? "nothing matches" : undefined },
        }),
    },
  });
  await act(async () => showView(allView));
  await settle();
  expect(within(region()).getByText(/Nothing waiting for your review/)).toBeTruthy();
  await act(async () =>
    fireEvent.click(within(region()).getByRole("button", { name: "Show everything" })),
  );
  await settle();
  expect(within(region()).getAllByRole("button", { name: /· alpha$/ }).length).toBeGreaterThan(0);
});

test("Forge opens on All projects, or on the one project that is on GitHub", async () => {
  setup(["alpha", "beta"]);
  await act(async () => openForge());
  await settle();
  expect(currentView(getHistory())).toMatchObject({ all: "default", project: "" });
  expect(within(region()).getByRole("combobox", { name: "Project" }).textContent).toContain(
    "All projects",
  );
});

test("the default All projects gives way when only one project is on GitHub", async () => {
  setup(["alpha", "beta"], {
    beta: { pullRequests: async () => failed("No remote.", "no_remote") },
  });
  await act(async () => openForge());
  await settle();
  expect(currentView(getHistory())).toMatchObject({ project: "alpha" });
  expect(currentView(getHistory())).not.toHaveProperty("all");
});

test("a repository reached by two projects counts once, and a search drops the waiting total", async () => {
  showEverythingInForge();
  setup(["alpha", "beta", "alpha-again"], { "alpha-again": createMockForgeSource("alpha") });
  await act(async () => showView(allView));
  await settle();
  await settle();
  const headings = () => [...region().querySelectorAll("h3")].map((h) => h.textContent);
  expect(headings()[0]).toBe("Needs your review 72");
  expect(screen.getByRole("button", { name: /^Forge/ }).textContent).toBe("Forge72");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  fireEvent.change(within(region()).getByLabelText("Search"), { target: { value: "sidebar 102" } });
  await act(async () => vi.advanceTimersByTime(400));
  vi.useRealTimers();
  await settle();
  expect(headings().every((h) => !h?.includes("72"))).toBe(true);
});
