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
  await screen.findByRole("dialog", { name: "Agent Tools" });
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
  expect(screen.getByText(/too old for these settings/)).toBeTruthy();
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
