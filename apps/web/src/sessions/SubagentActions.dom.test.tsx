import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { createMachinesStore } from "../machines/store";
import { openSettings } from "../shell/overlays";
import { openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { fakeMachines, localSummary } from "../test/machines";
import { agent, connectedState, fakeServer, machine, result, sessionEntity } from "../test/server";
import { T0 } from "../test/sessions";
import { mergedSource } from "./merged-source";
import { sampleSettings } from "./mock";
import { createServerSource } from "./server-source";

const hold = { reason: "Build", until: T0 + 10000 };
const child = { parent: "a", state: "working", mode: "ask" };
const held = { ...child, hold };
const stop = () => screen.getByRole("button", { name: "Stop the agent and running subagents" });
const clean: Array<() => void> = [];
afterEach(() => {
  for (const finish of clean.splice(0)) finish();
});

async function desktop(b: object | null = child) {
  const machines = fakeMachines([localSummary()]);
  const fake = fakeServer(connectedState(1));
  machines.part.server = () => fake.server;
  const store = createMachinesStore(machines.part);
  let owner!: ReturnType<typeof createServerSource>;
  const merged = mergedSource(
    store,
    ({ id }, slots) => (owner = createServerSource(machines.part.server(id), true, slots, id)),
  );
  clean.push(merged.close, store.start());
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  const entities = [
    machine("local", 1),
    sessionEntity("a", 1, { mode: "full-access" }),
    ...(b ? [sessionEntity("b", 1, b)] : []),
  ];
  fake.subscribed(1, {
    epoch: "e",
    seq: 1,
    reset: true,
    entities: [
      ...entities,
      {
        kind: "settings",
        id: "machine",
        seq: 1,
        data: { ...sampleSettings, defaultPermissionMode: "auto" },
      },
    ],
  });
  await waitFor(() => expect(merged.root.getState()?.sessions.length).toBe(b ? 2 : 1));
  const app = renderApp({ source: merged.root });
  clean.unshift(app.unmount);
  const source = merged.forMachine("local");
  function change(id: string, data: object) {
    const before = owner.getState();
    const shown = source.getState();
    fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, data)]);
    expect(owner.getState()).not.toBe(before);
    expect(source.getState()).toBe(shown);
  }
  async function replace(action: () => void) {
    const before = merged.root.getConnection();
    await act(async () => {
      fake.setState(connectedState(2));
      fake.subscribed(2, { epoch: "e", seq: 1, reset: false, entities: [] });
      await Promise.resolve();
      await Promise.resolve();
      expect(owner.getConnection()).toMatchObject({ live: true, state: { connection: 2 } });
      expect(merged.root.getConnection()).toBe(before);
      action();
    });
  }
  async function archiveMenu() {
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Title a,/ }));
    return screen.findByRole("menuitem", { name: "Archive" });
  }
  return { ...app, fake, source, change, replace, archiveMenu };
}

test("the old Stop button cannot stop a newly opened session before redraw", async () => {
  const { fake } = await desktop();
  await openSession("local/a");
  const original = stop();
  act(() => {
    showView({ kind: "session", id: "local/b" });
    original.click();
  });
  expect(fake.waiting()).not.toContain("sessions.stop");
});

test.each(["reason", "expiry", "state", "connection"])(
  "Stop confirmation expires when the child's %s changes before the merged frame",
  async (kind) => {
    const { fake, user, change, replace } = await desktop(held);
    await openSession("local/a");
    await user.click(stop());
    const confirm = within(await screen.findByRole("dialog")).getByRole("button", { name: "Stop" });
    if (kind === "connection") await replace(() => confirm.click());
    else
      act(() => {
        change(
          "b",
          kind === "state"
            ? { ...child, state: "done" }
            : {
                ...child,
                hold:
                  kind === "reason"
                    ? { ...hold, reason: "Other" }
                    : { ...hold, until: hold.until + 1 },
              },
        );
        confirm.click();
      });
    expect(fake.waiting()).not.toContain("sessions.stop");
  },
);

test("Stop confirms a hold acquired before the merged frame", async () => {
  const { fake, change } = await desktop();
  await openSession("local/a");
  const action = stop();
  act(() => {
    change("b", held);
    action.click();
  });
  expect(fake.waiting()).not.toContain("sessions.stop");
  const dialog = await screen.findByRole("dialog", { name: /Stop the background/ });
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
  expect(fake.waiting().filter((m) => m === "sessions.stop")).toHaveLength(1);
});

test.each(["missing ancestor", "new child"])(
  "Archive confirms a possible cascade with a %s",
  async (kind) => {
    const { fake, change, archiveMenu } = await desktop(
      kind === "new child" ? null : { parent: "missing" },
    );
    const action = await archiveMenu();
    if (kind === "missing ancestor") expect(fake.waiting()).toContain("sessions.get");
    act(() => {
      if (kind === "new child") change("b", { parent: "a" });
      action.click();
    });
    expect(fake.waiting()).not.toContain("sessions.archive");
    const dialog = await screen.findByRole("dialog", { name: /Archive this session/ });
    if (kind === "missing ancestor")
      expect(dialog.textContent).toContain("Some parent sessions could not be found");
    else await waitFor(() => expect(dialog.textContent).toContain("Known unarchived subagents: 1"));
  },
);

test("Archive confirmation stays on the original connection before the merged frame", async () => {
  const { fake, replace, archiveMenu } = await desktop({ parent: "a" });
  fireEvent.click(await archiveMenu());
  const confirm = within(await screen.findByRole("dialog")).getByRole("button", {
    name: "Archive",
  });
  await replace(() => confirm.click());
  expect(fake.waiting()).not.toContain("sessions.archive");
});

test("a limit edit cannot reach a replacement connection before the merged frame", async () => {
  const { fake, replace } = await desktop();
  act(() => openSettings("agent-tools"));
  const input = await screen.findByRole("textbox", { name: "Maximum nesting depth" });
  fireEvent.change(input, { target: { value: "6" } });
  await replace(() => fireEvent.blur(input));
  expect(fake.waiting()).not.toContain("settings.update");
});

test("permission selection respects a lower parent mode before the merged frame", async () => {
  const { fake, source, user, change } = await desktop();
  const set = vi.spyOn(source, "setMode");
  await openSession("local/b");
  await act(async () => {
    // Startup and the new-session view can each request a listing.
    for (const method of fake.waiting())
      if (method === "agents.list")
        fake.replyTo(
          "agents.list",
          result({
            agents: [
              {
                ...agent("fake", "Fake"),
                permissionModes: [
                  { mode: "ask", enforcedBy: "app" },
                  { mode: "full-access", enforcedBy: "agent" },
                ],
              },
            ],
          }),
        );
  });
  await user.click(await screen.findByRole("combobox", { name: "Permission mode" }));
  const option = await screen.findByRole("option", { name: /^Full access/ });
  expect(option.getAttribute("aria-disabled")).not.toBe("true");
  act(() => {
    change("a", { mode: "ask" });
    option.click();
  });
  expect(set).not.toHaveBeenCalled();
  expect(fake.waiting()).not.toContain("sessions.setMode");
});

test("a blur during the same limit save sends only one update", async () => {
  const { fake, source } = await desktop();
  act(() => openSettings("agent-tools"));
  const input = await screen.findByRole("textbox", { name: "Maximum nesting depth" });
  fireEvent.change(input, { target: { value: "6" } });
  const update = source.updateSettings;
  vi.spyOn(source, "updateSettings").mockImplementationOnce((change) => {
    fireEvent.blur(input);
    return update(change);
  });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(fake.waiting().filter((m) => m === "settings.update")).toHaveLength(1);
});
