import { missionPauseFeature, missionRestartFeature, missionsFeature } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { MissionError, type ConnectionStatus } from "../sessions";
import { renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { connectedState } from "../test/server";
import { createMockSource, day, minute, T0, useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { openProjectSettings } from "./settings";

beforeEach(() => useFakeClock());
afterEach(restoreRealTimers);

type Given = ReturnType<typeof friends>["mission"] & { silentSince?: number };

function sourceWith(change: (one: Given) => Given = (one) => one) {
  const { sample, mission } = friends();
  const running = { ...mission, mission: { ...mission.mission, pausedAt: null } };
  return createMockSource(sample, { missions: [change(running)] });
}

const silent = (silentSince: number) => (one: Given) => ({ ...one, silentSince });

type Source = ReturnType<typeof sourceWith>;

async function open(source: Source) {
  const app = renderApp({ source });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await screen.findByRole("textbox", { name: /message/i });
  return { ...app, source };
}

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: /message/i });
const line = () => screen.queryByRole("group", { name: "Silent coordinator" });
const words = () => line()?.querySelector("span")?.textContent;
const inLine = () => within(line()!);
const isOff = (element: HTMLElement) => element.getAttribute("aria-disabled") === "true";

/** Holds the restarts until one of them is answered. */
function holdRestarts(source: Source) {
  const store = source.missions!;
  const call = store.call;
  const answers: ((failure?: string) => void)[] = [];
  const asked: unknown[] = [];
  vi.spyOn(store, "call").mockImplementation((async (method: never, params: never) => {
    if (method !== "missions.restartCoordinator") return call(method, params);
    asked.push(params);
    const failure = await new Promise<string | undefined>((resolve) => answers.push(resolve));
    if (failure) throw new MissionError(failure, "agent_unavailable");
    return call(method, params);
  }) as never);
  return { asked, answer: (failure?: string) => act(async () => answers.shift()!(failure)) };
}

const signs = (source: Source, silentSince: number | null) =>
  act(() => {
    const store = source.missions!;
    const row = store.snapshot().rows.get(missionId)!;
    const data = { ...row.data, silentSince };
    store.apply([{ kind: "mission", id: missionId, seq: row.seq + 1, data }]);
  });

const status = (features: string[] | null) =>
  ({
    source: "server",
    live: features !== null,
    state: features
      ? connectedState(1, "0.0.0", features)
      : { state: "connecting", machine: "local" },
  }) as unknown as ConnectionStatus;

const settings = () => within(screen.getByRole("dialog", { name: "Project settings" }));
const row = () => settings().queryByText("Restart the coordinator")?.closest("div")?.parentElement;
const inRow = () => within(row()!.parentElement!);
const rowButton = () => inRow().getByRole<HTMLButtonElement>("button");

const openSettings = () =>
  act(() => openProjectSettings({ machine: "local", id: missionId }, { section: "advanced" }));

/** Opens the section of the settings that has the restart, without the chat behind it. */
async function advanced(source: Source) {
  const app = renderApp({ source });
  openSettings();
  await screen.findByRole("tab", { name: "Advanced" });
  const dialog = screen.getByRole("dialog", { name: "Project settings" });
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  return { ...app, source };
}

async function ask({ user }: Awaited<ReturnType<typeof advanced>>) {
  await user.click(rowButton());
  return screen.findByRole("dialog", { name: "Restart the coordinator?" });
}
const confirm = (question: HTMLElement) =>
  within(question).getByRole<HTMLButtonElement>("button", { name: "Restart" });

test("the line comes with the silence, first and without the focus, and goes with the next sign", async () => {
  const { source, user } = await open(sourceWith());
  expect(line()).toBeNull();
  await user.click(box());
  await user.keyboard("Are you there?");
  signs(source, T0 - 5 * minute);
  const time = new Date(T0 - 5 * minute).toLocaleTimeString(undefined, { timeStyle: "short" });
  expect(words()).toBe(`No sign of the coordinator since ${time}.`);
  expect(line()!.closest("[role=status]")).not.toBeNull();
  expect(document.activeElement).toBe(box());
  expect(box().value).toBe("Are you there?");
  await act(() => vi.advanceTimersByTimeAsync(2 * minute));
  expect(words()).toBe(`No sign of the coordinator since ${time}.`);
  signs(source, null);
  expect(line()).toBeNull();
});

test("a time of another day has its date", async () => {
  await open(sourceWith(silent(T0 - day)));
  const time = new Date(T0 - day).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  expect(words()).toBe(`No sign of the coordinator since ${time}.`);
});

test("a press restarts at once, and the line goes when it worked", async () => {
  const source = sourceWith(silent(T0));
  const restarts = holdRestarts(source);
  const { user } = await open(source);
  await user.click(inLine().getByRole("button", { name: "Restart" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(restarts.asked).toEqual([{ id: missionId }]);
  expect(words()).toBe("Restarting…");
  expect(isOff(inLine().getByRole("button"))).toBe(true);
  signs(source, null);
  expect(words()).toBe("Restarting…");
  await restarts.answer();
  await waitFor(() => expect(line()).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(box()));
});

test("a restart leaves the focus in a menu opened while it ran", async () => {
  const source = sourceWith(silent(T0));
  const restarts = holdRestarts(source);
  const { user } = await open(source);
  await user.click(inLine().getByRole("button", { name: "Restart" }));
  await user.click(screen.getByRole("button", { name: "Add to the message" }));
  const menu = await screen.findByRole("menu");
  await user.keyboard("{ArrowDown}");
  expect(menu.contains(document.activeElement)).toBe(true);
  const item = document.activeElement;
  await restarts.answer();
  await waitFor(() => expect(line()).toBeNull());
  expect(document.activeElement).toBe(item);
});

test("a failure stays with its reason until a restart works, also after a sign", async () => {
  const source = sourceWith(silent(T0));
  const restarts = holdRestarts(source);
  const { user } = await open(source);
  await user.click(inLine().getByRole("button", { name: "Restart" }));
  await restarts.answer("Its program is not there.");
  signs(source, null);
  expect(words()).toBe("The coordinator could not be restarted.");
  expect(inLine().getByText("Its program is not there.")).toBeTruthy();
  await user.click(inLine().getByRole("button", { name: "Try again" }));
  expect(words()).toBe("Restarting…");
  expect(inLine().queryByText("Its program is not there.")).toBeNull();
  await restarts.answer();
  await waitFor(() => expect(line()).toBeNull());
});

test("a failure goes when the person leaves the chat", async () => {
  const source = sourceWith(silent(T0));
  const restarts = holdRestarts(source);
  const { user } = await open(source);
  await user.click(inLine().getByRole("button", { name: "Restart" }));
  await restarts.answer("Its program is not there.");
  signs(source, null);
  act(() => showView({ kind: "missions" }));
  await waitFor(() => expect(line()).toBeNull());
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await waitFor(() => expect(box()).toBeTruthy());
  expect(line()).toBeNull();
});

test("the page of a thread has no line", async () => {
  await open(sourceWith(silent(T0)));
  expect(line()).not.toBeNull();
  act(() => showView({ kind: "session", id: "pairing" }));
  await waitFor(() => expect(line()).toBeNull());
  expect(box()).toBeTruthy();
});

test("without a connection the button of the line is off", async () => {
  const { source } = await open(sourceWith(silent(T0)));
  act(() => source.missions!.sync(status(null)));
  expect(isOff(inLine().getByRole("button", { name: "Restart" }))).toBe(true);
});

describe("the settings", () => {
  beforeEach(() => {
    useFastClock();
    vi.setSystemTime(T0);
  });

  test("the settings ask first, and Cancel and Escape change nothing", async () => {
    const source = sourceWith();
    const restarts = holdRestarts(source);
    const app = await advanced(source);
    expect(row()!.textContent).toContain("Try this when it no longer answers in the chat.");
    const question = await ask(app);
    expect(question.textContent).toContain(
      "It is back in a few seconds. What it is doing now is cut off, and then it goes on. Threads keep working.",
    );
    await waitFor(() => expect(document.activeElement).toBe(confirm(question)));
    await app.user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(rowButton()));
    expect(settings()).toBeTruthy();
    await app.user.click(within(await ask(app)).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Restart the coordinator?" })).toBeNull(),
    );
    expect(restarts.asked).toEqual([]);
  });

  test("the row says that it restarts and, for five seconds, that it did", async () => {
    const source = sourceWith();
    const restarts = holdRestarts(source);
    const app = await advanced(source);
    const question = await ask(app);
    await waitFor(() => expect(document.activeElement).toBe(confirm(question)));
    await app.user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(rowButton()));
    expect(restarts.asked).toEqual([{ id: missionId }]);
    expect(rowButton().textContent).toBe("Restarting…");
    expect(isOff(rowButton())).toBe(true);
    await restarts.answer();
    expect(rowButton().textContent).toBe("Restart");
    expect(inRow().getByRole("status").textContent).toBe("Restarted");
    await act(() => vi.advanceTimersByTimeAsync(4900));
    expect(inRow().getByRole("status").textContent).toBe("Restarted");
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(inRow().getByRole("status").textContent).toBe("");
  });

  test("a failure stands at the row until the next press, also after another section", async () => {
    const source = sourceWith();
    const restarts = holdRestarts(source);
    const app = await advanced(source);
    await app.user.click(confirm(await ask(app)));
    await restarts.answer("Its program is not there.");
    expect((await inRow().findByRole("alert")).textContent).toBe("Its program is not there.");
    await app.user.click(settings().getByRole("tab", { name: "Memory" }));
    await app.user.click(settings().getByRole("tab", { name: "Advanced" }));
    expect(inRow().getByRole("alert")).toBeTruthy();
    await app.user.click(confirm(await ask(app)));
    expect(inRow().queryByRole("alert")).toBeNull();
    await restarts.answer();
    expect(await inRow().findByText("Restarted")).toBeTruthy();
  });

  test("a successful retry in settings clears the failure in the chat", async () => {
    const source = sourceWith(silent(T0));
    const restarts = holdRestarts(source);
    const app = await open(source);
    await app.user.click(inLine().getByRole("button", { name: "Restart" }));
    await restarts.answer("Its program is not there.");
    signs(source, null);
    expect(inLine().getByText("Its program is not there.")).toBeTruthy();
    openSettings();
    await screen.findByRole("heading", { name: "Advanced" });
    await app.user.click(confirm(await ask(app)));
    await waitFor(() => expect(document.activeElement).toBe(rowButton()));
    await app.user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await restarts.answer();
    expect(restarts.asked).toHaveLength(2);
    expect(line()).toBeNull();
  });

  test("Pause reaches the server while a restart is still running", async () => {
    const source = sourceWith();
    const restarts = holdRestarts(source);
    const app = await advanced(source);
    await app.user.click(confirm(await ask(app)));
    await waitFor(() => expect(document.activeElement).toBe(rowButton()));
    await app.user.click(settings().getByRole("button", { name: "Pause" }));
    expect(source.missions!.call).toHaveBeenCalledWith("missions.pause", {
      id: missionId,
      paused: true,
    });
    expect(settings().getByRole("button", { name: "Resume" })).toBeTruthy();
    expect(rowButton().textContent).toBe("Restarting…");
    expect(isOff(rowButton())).toBe(true);
    await restarts.answer();
    expect(inRow().getByText("This project is paused.")).toBeTruthy();
    expect(isOff(rowButton())).toBe(true);
  });

  test("a restart goes on when the settings are closed", async () => {
    const source = sourceWith();
    const restarts = holdRestarts(source);
    const app = await advanced(source);
    await app.user.click(confirm(await ask(app)));
    await waitFor(() => expect(document.activeElement).toBe(rowButton()));
    await app.user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    openSettings();
    await screen.findByRole("heading", { name: "Advanced" });
    expect(rowButton().textContent).toBe("Restarting…");
    expect(isOff(rowButton())).toBe(true);
    await restarts.answer();
    await waitFor(() => expect(isOff(rowButton())).toBe(false));
  });

  test.each([
    ["is paused", { pausedAt: T0 }, "This project is paused."],
    ["is archived", { archivedAt: T0 }, "This project is archived."],
    ["has no coordinator yet", { session: null }, "The coordinator has not started yet."],
  ])("the row is off with the reason when the project %s", async (_, fields, reason) => {
    await advanced(sourceWith((one) => ({ ...one, mission: { ...one.mission, ...fields } })));
    expect(isOff(rowButton())).toBe(true);
    expect(inRow().getByText(reason)).toBeTruthy();
  });

  test("the row is off without a connection", async () => {
    const { source } = await advanced(sourceWith());
    act(() => source.missions!.sync(status(null)));
    expect(isOff(rowButton())).toBe(true);
    expect(inRow().getByText("Its computer is not connected.")).toBeTruthy();
  });

  test("only a server that announces it has the row", async () => {
    const { source } = await advanced(sourceWith());
    const older = [missionsFeature, missionPauseFeature];
    act(() => source.missions!.sync(status(older)));
    expect(settings().getByText("Pause the project")).toBeTruthy();
    expect(row()).toBeUndefined();
    act(() => source.missions!.sync(status([...older, missionRestartFeature])));
    expect(row()).toBeTruthy();
  });
});
