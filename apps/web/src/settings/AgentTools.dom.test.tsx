import { readEvent, readOutcome } from "../desktop/server";
import { startApp } from "../test/agents";
import { liveSource, onLocal, result } from "../test/server";
import { act, fireEvent, screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { createMockSource, sampleSettings } from "../sessions/mock";
import { failed } from "../sessions/project-actions";
import { renderApp } from "../test/app";

async function open() {
  act(() => {
    runCommand(commandById("settings.agent-tools"));
  });
  await screen.findByRole("dialog", { name: "Agent tools" });
  return screen.getAllByRole<HTMLInputElement>("textbox");
}

test("limits reject invalid pasted values and send just one change for Enter and blur", async () => {
  const { source } = renderApp();
  const save = vi.spyOn(source, "updateSettings");
  const inputs = await open();
  expect(inputs.map((i) => i.value)).toEqual(["4", "4", "3"]);
  for (const [index, field, max] of [
    [0, "subagentDepth", 8],
    [1, "subagentsRunning", 16],
    [2, "subagentFailures", 10],
  ] as const) {
    const input = inputs[index]!;
    for (const value of ["", "0", "1.5", "1e1", "-1", "001", "12x", String(max + 1)]) {
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
      expect(screen.getByRole("alert").textContent).toContain(`1 to ${max}`);
    }
    expect(save).toHaveBeenCalledTimes(index);
    fireEvent.change(input, { target: { value: String(max) } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.blur(input);
    });
    expect(save).toHaveBeenLastCalledWith({ [field]: max });
  }
  expect(save).toHaveBeenCalledTimes(3);
});

test("older servers show read-only defaults, then follow settings and report refusals", async () => {
  const source = createMockSource({ projects: [], sessions: [], settings: null });
  renderApp({ source });
  const fields = await open();
  expect(fields.every((i) => i.disabled && i.readOnly)).toBe(true);
  expect(screen.getAllByText(/Update the server on/)).toHaveLength(5);
  for (const control of screen.getAllByRole("switch")) {
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(control.getAttribute("aria-disabled")).toBe("true");
  }
  act(() => source.put({ settings: { ...sampleSettings, subagentDepth: 1 } }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Maximum nesting depth" });
  expect(input.value).toBe("1");
  vi.spyOn(source, "updateSettings").mockResolvedValue(failed("Change refused"));
  fireEvent.change(input, { target: { value: "2" } });
  fireEvent.blur(input);
  expect((await screen.findByRole("alert")).textContent).toBe("Change refused");
  expect(input.value).toBe("1");
});

test("the server receives only the changed limit, pending edits wait and a reconnect discards drafts", async () => {
  const settings = {
    kind: "settings",
    id: "machine",
    seq: 1,
    data: { ...sampleSettings, defaultPermissionMode: "auto" },
  } as const;
  const { source, fake } = await liveSource({ entities: [settings] });
  renderApp({ source });
  await open();
  const running = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Maximum running at once per session" });
  const failures = () =>
    screen.getByRole<HTMLInputElement>("textbox", {
      name: "Stop after this many failed starts in a row",
    });
  fireEvent.change(running(), { target: { value: "16" } });
  fireEvent.blur(running());
  expect(running().disabled).toBe(true);
  expect(fake.requests.filter((r) => r.method === "settings.update").map((r) => r.params)).toEqual([
    { subagentsRunning: 16 },
  ]);
  await act(async () => {
    fake.changed(1, "e1", 1, 2, [
      {
        ...settings,
        seq: 2,
        data: { ...settings.data, subagentsRunning: 16, subagentFailures: 10 },
      },
    ]);
    fake.replyTo("settings.update", result({}));
  });
  expect(running().value).toBe("16");
  expect(failures().value).toBe("10");
  fireEvent.change(failures(), { target: { value: "7" } });
  act(() => fake.setState({ state: "connecting", ...onLocal }));
  expect(failures().disabled).toBe(true);
  expect(failures().value).toBe("10");
  expect(fake.waiting()).not.toContain("settings.update");
});

test("a new connection discards an edited limit even if blur precedes redraw", async () => {
  const { source } = startApp({ sessions: [] });
  const update = vi.spyOn(source, "updateSettings");
  const [depth] = await open();
  fireEvent.change(depth!, { target: { value: "6" } });
  act(() => {
    source.reconnect();
    fireEvent.blur(depth!);
  });
  expect(update).not.toHaveBeenCalled();
});

test("access follows the machine, sends one field and waits for reported values", async () => {
  const settings = {
    kind: "settings",
    id: "machine",
    seq: 1,
    data: { ...sampleSettings, defaultPermissionMode: "auto" },
  } as const;
  const { source, fake } = await liveSource({ entities: [settings] });
  renderApp({ source });
  await open();
  const access = () => screen.getByRole("switch", { name: /propose changes/ });
  const answer = () => screen.getByRole("switch", { name: /answer ordinary/ });
  expect(screen.getByText(/Every change needs your approval, even in full access/)).toBeTruthy();
  expect(screen.getByText(/cannot answer themselves/)).toBeTruthy();
  expect(screen.getByText(/retrieve credentials/)).toBeTruthy();
  expect(document.body.textContent).not.toContain("personOnly");
  expect(fake.waiting()).not.toContain("settings.update");
  expect(access().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(access());
  fireEvent.click(access());
  expect(access().getAttribute("aria-disabled")).toBe("true");
  expect(access().getAttribute("aria-checked")).toBe("false");
  expect(fake.requests.filter((r) => r.method === "settings.update").map((r) => r.params)).toEqual([
    { agentSettingsAccess: "widened" },
  ]);
  await act(async () =>
    fake.replyTo("settings.update", {
      outcome: "error",
      code: "invalid_params",
      message: "refused",
    }),
  );
  expect(screen.getByRole("alert").textContent).toMatch(/refused/);
  fireEvent.click(answer());
  expect(fake.requests.at(-1)?.params).toEqual({ agentAnswerScope: "any" });
  await act(async () => fake.replyTo("settings.update", result({})));
  expect(answer().getAttribute("aria-checked")).toBe("false");
  act(() =>
    fake.changed(1, "e1", 1, 2, [
      {
        ...settings,
        seq: 2,
        data: { ...settings.data, agentSettingsAccess: "widened", agentAnswerScope: "any" },
      },
    ]),
  );
  for (const el of [access(), answer()]) expect(el.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(access());
  fireEvent.click(answer());
  expect(fake.requests.filter((r) => r.method === "settings.update").map((r) => r.params)).toEqual([
    { agentSettingsAccess: "default" },
    { agentAnswerScope: "started" },
  ]);
  act(() => fake.setState({ state: "connecting", ...onLocal }));
  expect(answer().getAttribute("aria-disabled")).toBe("true");
});

test("unknown access values leave snapshots and changes readable without accepting invalid settings", async () => {
  const settings = {
    kind: "settings",
    id: "machine",
    seq: 1,
    data: { ...sampleSettings, agentSettingsAccess: "future", agentAnswerScope: "any" },
  };
  const snapshot = (data: unknown) =>
    readOutcome("directory.subscribe", {
      outcome: "result",
      connection: 1,
      result: { epoch: "e1", seq: 1, reset: true, entities: [{ ...settings, data }] },
    });
  const event = (data: unknown) =>
    readEvent({
      connection: 1,
      name: "directory.changed",
      data: { epoch: "e1", previous: 1, seq: 2, entities: [{ ...settings, seq: 2, data }] },
    });
  const invalid = { ...settings.data, subagentDepth: 99 };
  expect(snapshot(invalid)).toMatchObject({ outcome: "result", result: { entities: [] } });
  expect(event(invalid)).toMatchObject({ kind: "event", data: { entities: [] } });
  const reply = snapshot(settings.data);
  if (reply.outcome !== "result") throw Error("Unknown access broke the snapshot");
  const { source, fake } = await liveSource({ entities: reply.result.entities });
  renderApp({ source });
  await open();
  const access = () => screen.getByRole("switch", { name: /propose changes/ });
  const answer = () => screen.getByRole("switch", { name: /answer ordinary/ });
  function restrictive(control: HTMLElement) {
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(control.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(/Update the server on/)).toBeTruthy();
    fireEvent.click(control);
  }
  restrictive(access());
  expect(answer().getAttribute("aria-checked")).toBe("true");
  const changed = event({
    ...settings.data,
    agentSettingsAccess: "widened",
    agentAnswerScope: "future",
  });
  if (changed?.kind !== "event" || changed.name !== "directory.changed")
    throw Error("Unknown access broke the event");
  act(() => fake.changed(1, "e1", 1, 2, changed.data.entities));
  restrictive(answer());
  expect(access().getAttribute("aria-checked")).toBe("true");
  expect(fake.waiting()).not.toContain("settings.update");
});

test("pending access survives leaving Agent tools and only blocks that field", async () => {
  const { source, fake } = await liveSource({
    entities: [
      {
        kind: "settings",
        id: "machine",
        seq: 1,
        data: { ...sampleSettings, defaultPermissionMode: "auto" },
      },
    ],
  });
  renderApp({ source });
  await open();
  const access = () => screen.getByRole("switch", { name: /propose changes/ });
  fireEvent.click(access());
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  expect(screen.queryByRole("switch", { name: /propose changes/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Agent tools" }));
  fireEvent.click(access());
  expect(fake.waiting().filter((m) => m === "settings.update")).toHaveLength(1);
  expect(access().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByRole("switch", { name: /answer ordinary/ }));
  expect(fake.requests.at(-1)?.params).toEqual({ agentAnswerScope: "any" });
  await act(async () => fake.replyTo("settings.update", result({})));
  expect(access().getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => fake.replyTo("settings.update", result({})));
});
