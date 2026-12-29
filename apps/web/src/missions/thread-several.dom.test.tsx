import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { MissionError } from "../sessions/mission-store";
import { openSessionAt } from "../sessions";
import { showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { missionId } from "../test/missions";
import {
  button,
  chatBox,
  dotsOf,
  entry,
  everyRow,
  focused,
  group,
  held,
  idOf,
  interceptThreads,
  listPlace,
  openProject,
  pane,
  reply,
  row,
  threadPlace,
  tickedOnes,
  tickOf,
  view,
} from "../test/project-threads";

beforeEach(useFastClock);

const undoButton = () => screen.queryByRole("button", { name: "Undo" });
const search = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Search threads" });
const selected = () => screen.queryByRole("toolbar", { name: "Selected threads" });
const press = (name: string) => within(selected()!).getByRole("button", { name });
type App = Awaited<ReturnType<typeof openProject>>;

async function resolveRow(app: App, name: string) {
  await app.openMenu(name);
  await app.user.click(entry(/^Resolve/));
  await waitFor(() => expect(undoButton()).toBeTruthy());
}

async function tick({ user }: App, ...names: readonly string[]) {
  for (const name of names) {
    await user.hover(row(name));
    await user.click(tickOf(name));
  }
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("Undo", () => {
  test("opens the thread again, and its row has the focus", async () => {
    const app = await openProject();
    await resolveRow(app, "names");
    await app.user.click(undoButton()!);
    await waitFor(() => expect(group("Idle")).toContain("names"));
    await waitFor(() => expect(focused()).toBe(row("names")));
    expect(undoButton()).toBeNull();
  });

  test("with Ctrl+Z in the list, but not in the search", async () => {
    const app = await openProject();
    await resolveRow(app, "names");
    await app.user.click(search());
    await app.user.keyboard("{Control>}z{/Control}");
    await pass(50);
    expect(row("names")).toBeNull();
    act(() => row("invite").focus());
    await app.user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(focused()).toBe(row("names")));
  });

  test("stays 8 seconds, not counting the time with the pointer or the focus in it", async () => {
    const app = await openProject();
    await resolveRow(app, "names");
    await pass(7000);
    fireEvent.pointerEnter(undoButton()!.parentElement!);
    await pass(20_000);
    expect(undoButton()).toBeTruthy();
    fireEvent.pointerLeave(undoButton()!.parentElement!);
    await pass(500);
    act(() => undoButton()!.focus());
    await pass(20_000);
    expect(undoButton()).toBeTruthy();
    act(() => chatBox().focus());
    await pass(9000);
    expect(undoButton()).toBeNull();
    expect(row("names")).toBeNull();
  });

  test("is for the last one only, whose time begins anew", async () => {
    const app = await openProject();
    await resolveRow(app, "names");
    await pass(6000);
    await resolveRow(app, "tray");
    await waitFor(() => expect(screen.getByText("Resolved “Icon in the tray”.")).toBeTruthy());
    await pass(6000);
    await app.user.click(undoButton()!);
    await waitFor(() => expect(row("tray")).toBeTruthy());
    expect(row("names")).toBeNull();
  });

  test("goes when the thread is opened elsewhere, and when the person leaves the project", async () => {
    const app = await openProject();
    await resolveRow(app, "names");
    await act(() =>
      app.source.missions!.call("missions.changeThread", {
        id: missionId,
        thread: idOf("names"),
        resolved: false,
      }),
    );
    await waitFor(() => expect(undoButton()).toBeNull());
    await resolveRow(app, "names");
    act(() => openSessionAt(app.source, "mine"));
    act(() => showView(listPlace));
    await waitFor(() => expect(row("invite")).toBeTruthy());
    expect(undoButton()).toBeNull();
  });
});

describe("several at once", () => {
  test("are ticked with the pointer and with Space, which opens nothing", async () => {
    const app = await openProject();
    expect(tickOf("invite")).toBeNull();
    await tick(app, "invite");
    expect(selected()!.textContent).toContain("1 selected");
    act(() => row("names").focus());
    await app.user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(focused()).toBe(tickOf("names"));
    await app.user.keyboard(" ");
    expect(tickedOnes()).toEqual(expect.arrayContaining(["invite", "names"]));
    expect(within(selected()!).getByRole("status").textContent).toBe("2 selected");
    expect(view()).toEqual(listPlace);
    for (const name of ["laptop", "windows", "sound", "tray", "star"])
      expect(tickOf(name)).toBeTruthy();
    expect(tickOf("guide")).toBeNull();
  });

  test("are resolved in the order of the list; what cannot be stays ticked and says why", async () => {
    const app = await openProject();
    const calls: string[] = [];
    interceptThreads(app.source, ({ thread }, go) => {
      calls.push(thread);
      return go();
    });
    await tick(app, "names", "laptop", "star");
    await app.user.click(press("Resolve"));
    await waitFor(() => expect(screen.getByText("Resolved 2 threads.")).toBeTruthy());
    expect(calls).toEqual([idOf("star"), idOf("names")]);
    expect(tickedOnes()).toEqual(["laptop"]);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("1 could not be resolved");
    expect(alert.textContent).toContain("“Laptop between two networks”:");
    expect(alert.textContent).toContain("It is still at work.");
    await app.user.click(undoButton()!);
    await waitFor(() => expect(group("Pinned")).toEqual(["star"]));
    await waitFor(() => expect(row("names")).toBeTruthy());
    await waitFor(() => expect(focused()).toBe(row("star")));
    expect(tickedOnes()).toEqual(["laptop"]);
  });

  test("give the focus to the next row that is left", async () => {
    const app = await openProject();
    const rows = everyRow();
    const chosen = ["invite", "names", "tray"].sort((a, b) => rows.indexOf(a) - rows.indexOf(b));
    await tick(app, ...chosen);
    await app.user.click(press("Resolve"));
    const next = rows.slice(rows.indexOf(chosen[2]!)).find((name) => !chosen.includes(name))!;
    await waitFor(() => expect(focused()).toBe(row(next)));
    expect(selected()).toBeNull();
  });

  test("stop where the connection is lost, and the rest stays ticked", async () => {
    const app = await openProject();
    let count = 0;
    interceptThreads(app.source, (_params, go) =>
      ++count > 1 ? Promise.reject(new MissionError("The connection was lost.", "lost")) : go(),
    );
    await tick(app, "star", "invite", "names");
    await app.user.click(press("Resolve"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(count).toBe(2);
    expect(tickedOnes()).toEqual(expect.arrayContaining(["invite", "names"]));
    expect(screen.getByText("Resolved “Star on the first page”.")).toBeTruthy();
  });

  test("are busy together while the server works", async () => {
    const app = await openProject();
    const { wait, release } = held();
    interceptThreads(app.source, (_params, go) => wait.then(go));
    await tick(app, "invite", "names");
    await app.user.click(press("Resolve"));
    expect(press("Resolve").getAttribute("aria-disabled")).toBe("true");
    expect(press("Clear selection").getAttribute("aria-disabled")).toBe("true");
    release();
    await waitFor(() => expect(selected()).toBeNull());
  });

  test("lose the tick of a row that is folded, not found or resolved elsewhere", async () => {
    const app = await openProject();
    await tick(app, "laptop", "invite", "names", "tray");
    await app.user.click(button(/^Working/));
    await waitFor(() => expect(tickedOnes()).not.toContain("laptop"));
    await app.user.click(button(/^Working/));
    expect(tickedOnes()).not.toContain("laptop");
    await act(() =>
      app.source.missions!.call("missions.changeThread", {
        id: missionId,
        thread: idOf("tray"),
        resolved: true,
      }),
    );
    await waitFor(() => expect(tickedOnes()).toHaveLength(2));
    await app.user.type(search(), "short names");
    await waitFor(() => expect(everyRow()).toEqual(["names"]));
    await app.user.clear(search());
    await waitFor(() => expect(everyRow().length).toBeGreaterThan(4));
    expect(tickedOnes()).toEqual(["names"]);
  });

  test("Escape closes a menu, then clears the ticks, then the words of the search", async () => {
    const app = await openProject({ width: 1900 });
    await app.user.type(search(), "a");
    await tick(app, "names");
    await app.openMenu("star");
    await app.user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(tickedOnes()).toEqual(["names"]);
    act(() => search().focus());
    await app.user.keyboard("{Escape}");
    expect(selected()).toBeNull();
    expect(search().value).toBe("a");
    await app.user.keyboard("{Escape}");
    expect(search().value).toBe("");
    expect(pane().getByRole("tab", { name: /^Threads/ })).toBeTruthy();
  });

  test("Clear selection gives the focus to the first row that was ticked", async () => {
    const app = await openProject();
    await tick(app, "names", "star");
    await app.user.click(press("Clear selection"));
    expect(selected()).toBeNull();
    await waitFor(() => expect(focused()).toBe(row("star")));
  });

  test("a press on another row opens it and clears all, and its menu acts on that one", async () => {
    const app = await openProject();
    await tick(app, "names", "star");
    await app.openMenu("tray");
    await app.user.click(entry(/^Resolve/));
    await waitFor(() => expect(row("tray")).toBeNull());
    expect(tickedOnes()).toHaveLength(2);
    await app.user.click(row("invite"));
    await reply();
    expect(view()).toEqual(threadPlace("invite"));
    await app.user.click(button("Back to the threads"));
    expect(tickedOnes()).toEqual([]);
    await tick(app, "names");
    await app.user.click(pane().getByRole("tab", { name: /^Rules/ }));
    await app.user.click(pane().getByRole("tab", { name: /^Threads/ }));
    expect(tickedOnes()).toEqual([]);
  });
});

test("Tab goes from the box to the row to the dots, and the arrows keep to one of them", async () => {
  const { user } = await openProject();
  const [first, second] = everyRow().filter((name) => name !== "guide") as [string, string];
  act(() => row(first).focus());
  await user.tab();
  expect(focused()).toBe(dotsOf(first));
  await user.keyboard("{ArrowDown}");
  expect(focused()).toBe(dotsOf(second));
  await user.tab({ shift: true });
  await user.tab({ shift: true });
  expect(focused()).toBe(tickOf(second));
  await user.keyboard("{ArrowUp}");
  expect(focused()).toBe(tickOf(first));
  await user.keyboard("{End}");
  expect(focused()).toBe(row(everyRow().at(-1)!));
});
