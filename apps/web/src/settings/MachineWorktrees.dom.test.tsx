import { act, fireEvent, screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { readDesktop } from "../desktop/desktop";
import { noMachine } from "../desktop/server";
import { chooseSource } from "../sessions/choose";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { fakeMachines } from "../test/machines";
import {
  connectedState,
  fakeServer,
  liveSource,
  machine,
  onLocal,
  restart,
  result,
} from "../test/server";

const days = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Propose worktrees not used for" });
const sweep = () => screen.getByRole("switch", { name: "Remove merged worktrees automatically" });
const cleanup = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Clean up worktrees…" });
const settings = {
  kind: "settings",
  id: "machine",
  seq: 1,
  data: {
    defaultPermissionMode: "auto",
    defaultProjectTrust: "ask",
    worktreeIdleDays: 14,
    worktreeSweep: false,
  },
} as const;

async function open() {
  act(() => openSettings("worktrees"));
  await screen.findByRole("dialog", { name: "Worktrees" });
}

test("days save on blur only, never saving invalid input or a truncated prefix", async () => {
  const { source, user } = renderApp();
  const save = vi.spyOn(source, "updateSettings");
  await open();
  const input = days();
  expect(input.value).toBe("14");
  expect(screen.getByText(/Inactivity alone never/)).toBeTruthy();
  await user.clear(input);
  await user.type(input, "1234");
  expect(input.value.length).toBeLessThanOrEqual(3);
  await user.tab();
  expect(screen.getByRole("alert").textContent).toContain("1 to 365");
  for (const invalid of ["1.5", "-2", "1e1"]) {
    await user.clear(input);
    await user.type(input, invalid);
    await user.tab();
    expect(screen.getByRole("alert").textContent).toContain("1 to 365");
  }
  for (const value of ["", "0", "366", "-1", "1.5", "1e1", "0001", "1x"]) {
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    expect(screen.getByRole("alert").textContent).toContain("1 to 365");
  }
  fireEvent.change(input, { target: { value: "014" } });
  fireEvent.blur(input);
  expect(input.value).toBe("14");
  expect(save).not.toHaveBeenCalled();
  await user.clear(input);
  await user.type(input, "1");
  expect(save).not.toHaveBeenCalled();
  await user.tab();
  expect(save).toHaveBeenCalledExactlyOnceWith({ worktreeIdleDays: 1 });
  await user.clear(input);
  await user.type(input, "365");
  await user.tab();
  expect(save).toHaveBeenLastCalledWith({ worktreeIdleDays: 365 });
  expect(source.getState()?.settings?.worktreeIdleDays).toBe(365);
});

test("the sweep starts off and sends both booleans alone, following the directory on refusal or change", async () => {
  const source = createMockSource({ sessions: [], projects: [] });
  const { user } = renderApp({ source });
  const save = vi.spyOn(source, "updateSettings");
  await open();
  const control = sweep();
  expect(control.getAttribute("aria-checked")).toBe("false");
  const description = screen.getByText(/a minute after/);
  for (const phrase of [
    "daily",
    "app closed",
    "merged worktrees and their branches",
    "uncommitted or unpushed",
    "in its session",
  ])
    expect(description.textContent?.replace(/\s+/g, " ")).toContain(phrase);
  control.focus();
  await user.keyboard(" ");
  expect(save).toHaveBeenCalledExactlyOnceWith({ worktreeSweep: true });
  expect(control.getAttribute("aria-checked")).toBe("true");
  await user.click(control);
  expect(save).toHaveBeenLastCalledWith({ worktreeSweep: false });
  expect(control.getAttribute("aria-checked")).toBe("false");
  save.mockResolvedValueOnce(failed("Cannot enable\u202e"));
  await user.click(control);
  expect(screen.getByRole("alert").textContent).toBe("Cannot enable[U+202E]");
  expect(control.getAttribute("aria-checked")).toBe("false");
  await act(async () => {
    await source.updateSettings({ worktreeIdleDays: 88 });
    await source.updateSettings({ worktreeSweep: true });
  });
  expect(days().value).toBe("88");
  expect(control.getAttribute("aria-checked")).toBe("true");
});

test("a pending save disables both writers and a refusal keeps the typed days for correction", async () => {
  const { source, user } = renderApp();
  const pending = deferred<Outcome<void>>();
  const save = vi.spyOn(source, "updateSettings").mockReturnValueOnce(pending.promise);
  await open();
  await user.clear(days());
  await user.type(days(), "73");
  await user.tab();
  expect(days().disabled).toBe(true);
  expect(sweep().hasAttribute("data-disabled")).toBe(true);
  await act(async () => pending.resolve(failed("Denied\nnow")));
  expect(days().value).toBe("73");
  expect(days().disabled).toBe(false);
  expect(screen.getByRole("alert").textContent).toBe("Denied\\nnow");
  await user.clear(days());
  await user.type(days(), "71");
  await user.tab();
  expect(save).toHaveBeenLastCalledWith({ worktreeIdleDays: 71 });
  expect(screen.queryByRole("alert")).toBeNull();
  save.mockResolvedValueOnce(ok(undefined));
  await user.click(sweep());
  expect(sweep().getAttribute("aria-checked")).toBe("false");
});

test("a Windows client without a machine cannot start cleanup or edit worktree settings", async () => {
  const fake = fakeServer(noMachine);
  const desktop = readDesktop({
    platform: "windows",
    localServer: false,
    server: { ...fake.server, dropUpload: vi.fn() },
    machines: fakeMachines([]).part,
  });
  const source = chooseSource(desktop, () => {
    throw Error("Unexpected sample data");
  });
  const { user } = renderApp({ desktop, source });
  await screen.findByRole("heading", { name: "Connect to a machine" });
  const command = commandById("worktrees.cleanup");
  expect(command.available()).toBe(false);
  expect(runCommand(command)).toBe(false);
  act(() => openSettings("worktrees"));
  const general = await screen.findByRole("dialog", { name: "Worktrees" });
  expect(general.textContent).toContain("Not connected.");
  expect(general.textContent).toContain("Connect to a machine to change this setting.");
  expect(cleanup().disabled).toBe(true);
  await user.click(cleanup());
  expect(screen.queryByRole("textbox", { name: "Propose worktrees not used for" })).toBeNull();
  expect(
    screen.queryByRole("switch", { name: "Remove merged worktrees automatically" }),
  ).toBeNull();
  expect(fake.requests).toHaveLength(0);
});

test("a live directory alone cannot enable cleanup or writes without a selected machine", async () => {
  const { source } = await liveSource({ entities: [settings] });
  const connection = source.getConnection();
  if (connection.source !== "server") throw Error("Expected a server connection");
  vi.spyOn(source, "getConnection").mockReturnValue({ ...connection, state: noMachine });
  renderApp({ source });
  expect(commandById("worktrees.cleanup").available()).toBe(false);
  await open();
  expect(cleanup().disabled).toBe(true);
  expect(days().disabled).toBe(true);
  expect(sweep().hasAttribute("data-disabled")).toBe(true);
});

test("Worktrees and the palette use the chosen machine, and disconnect disables cleanup and settings", async () => {
  const { source, fake } = await liveSource({ entities: [settings] });
  const { user } = renderApp({ source });
  const command = commandById("worktrees.cleanup");
  await open();
  expect(command.available()).toBe(true);
  expect(cleanup().disabled).toBe(false);
  expect(screen.getByRole("dialog", { name: "Worktrees" }).textContent).toContain(
    "Applies to this computer.",
  );
  await user.click(sweep());
  expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
    worktreeSweep: true,
  });
  expect(days().disabled).toBe(true);
  await act(async () => {
    fake.changed(1, "e1", 1, 2, [
      { ...settings, seq: 2, data: { ...settings.data, worktreeSweep: true } },
    ]);
    fake.replyTo("settings.update", result({}));
  });
  await user.click(sweep());
  expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
    worktreeSweep: false,
  });
  await act(async () => {
    fake.replyTo("settings.update", result({}));
    fake.changed(1, "e1", 2, 3, [
      { ...settings, seq: 3, data: { ...settings.data, worktreeIdleDays: 17 } },
    ]);
  });
  expect(days().value).toBe("17");
  expect(sweep().getAttribute("aria-checked")).toBe("false");
  act(() => fake.setState({ state: "connecting", ...onLocal }));
  expect(command.available()).toBe(false);
  expect(runCommand(command)).toBe(false);
  expect(cleanup().disabled).toBe(true);
  expect(screen.getByRole("dialog", { name: "Worktrees" }).textContent).toContain("Not connected");
  expect(days().disabled).toBe(true);
  expect(sweep().hasAttribute("data-disabled")).toBe(true);
  expect(fake.waiting()).not.toContain("worktrees.cleanupPlan");
});

test("changing machines while saving days discards the edit and any reply for the old machine", async () => {
  const { source, fake } = await liveSource({ entities: [settings] });
  const { user } = renderApp({ source });
  await open();
  await user.clear(days());
  await user.type(days(), "29");
  await user.tab();
  expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
    worktreeIdleDays: 29,
  });
  await act(async () => {
    fake.setState(connectedState(2, "1", [], "remote"));
    fake.subscribed(2, {
      epoch: "e2",
      seq: 1,
      reset: true,
      entities: [
        machine("Laptop", 1),
        { ...settings, data: { ...settings.data, worktreeIdleDays: 3, worktreeSweep: true } },
      ],
    });
    fake.replyTo("settings.update", {
      outcome: "error",
      code: "invalid_params",
      message: "Old machine",
    });
  });
  expect(screen.getByRole("dialog", { name: "Worktrees" }).textContent).toContain("Laptop");
  expect(days().value).toBe("3");
  expect(sweep().getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fake.waiting()).not.toContain("settings.update");
});

test("a new connection before blur receives no old edit", async () => {
  const { source, fake } = await liveSource({ entities: [settings] });
  renderApp({ source });
  await open();
  const input = days();
  fireEvent.change(input, { target: { value: "77" } });
  act(() => {
    fake.setState(connectedState(2));
    fireEvent.blur(input);
  });
  expect(fake.waiting()).not.toContain("settings.update");
});

const page = (name: string) => screen.getByRole("button", { name });

test("returning to Worktrees keeps a pending days save exclusive and preserves refused days", async () => {
  const { source, user } = renderApp();
  const pending = deferred<Outcome<void>>();
  const save = vi.spyOn(source, "updateSettings").mockReturnValueOnce(pending.promise);
  await open();
  await user.clear(days());
  await user.type(days(), "73");
  await user.click(page("Shortcuts"));
  expect(save).toHaveBeenCalledExactlyOnceWith({ worktreeIdleDays: 73 });
  await user.click(page("Worktrees"));
  await user.click(sweep());
  expect(save).toHaveBeenCalledExactlyOnceWith({ worktreeIdleDays: 73 });
  expect(days().disabled).toBe(true);
  expect(sweep().hasAttribute("data-disabled")).toBe(true);
  await act(async () => pending.resolve(failed("Days refused")));
  expect(days().value).toBe("73");
  expect(screen.getByRole("alert").textContent).toBe("Days refused");
  await user.click(page("Shortcuts"));
  await user.click(page("Worktrees"));
  expect(days().value).toBe("73");
  expect(screen.getByRole("alert").textContent).toBe("Days refused");
  await user.click(sweep());
  expect(save).toHaveBeenLastCalledWith({ worktreeSweep: true });
});

test("a sweep refusal arriving after Worktrees reopens is shown with the committed switch value", async () => {
  const { source, user } = renderApp();
  const pending = deferred<Outcome<void>>();
  const save = vi.spyOn(source, "updateSettings").mockReturnValueOnce(pending.promise);
  await open();
  await user.click(sweep());
  expect(save).toHaveBeenCalledExactlyOnceWith({ worktreeSweep: true });
  await user.click(page("Shortcuts"));
  await user.click(page("Worktrees"));
  await act(async () => pending.resolve(failed("Sweep refused")));
  expect(sweep().getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("alert").textContent).toBe("Sweep refused");
  expect(days().disabled).toBe(false);
  await user.click(sweep());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(sweep().getAttribute("aria-checked")).toBe("true");
});

test("reconnecting while away from Worktrees drops pending edits and ignores a late refusal", async () => {
  const { source, fake } = await liveSource({ entities: [settings] });
  const { user } = renderApp({ source });
  const pending = deferred<Outcome<void>>();
  vi.spyOn(source, "updateSettings").mockReturnValueOnce(pending.promise);
  await open();
  await user.clear(days());
  await user.type(days(), "73");
  await user.click(page("Shortcuts"));
  await act(async () => restart(fake, [settings]));
  await user.click(page("Worktrees"));
  expect(days().value).toBe("14");
  expect(days().disabled).toBe(false);
  await user.click(sweep());
  expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
    worktreeSweep: true,
  });
  await act(async () => pending.resolve(failed("Old refusal")));
  expect(days().disabled).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => fake.replyTo("settings.update", result({}, 2)));
  expect(days().disabled).toBe(false);
});
