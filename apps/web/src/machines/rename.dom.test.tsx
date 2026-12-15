import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { settingsEntityId, type Entity } from "@whaleshark/protocol";
import type { ServerState } from "../desktop/server";
import { createServerSource } from "../sessions/server-source";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { connectedState, fakeServer, result } from "../test/server";
import { messages } from "./fields";
import { createWorkspace } from "./workspace";

const named = (seq: number, name: string, hostName: string | null): Entity[] => [
  { kind: "machine", id: "m", seq, data: { name, ...(hostName && { hostName }) } },
  {
    kind: "settings",
    id: settingsEntityId,
    seq,
    data: {
      defaultPermissionMode: "ask",
      defaultProjectTrust: "ask",
      ...(name === hostName ? {} : { displayName: name }),
    },
  },
];

async function start({
  name = "forge",
  hostName = "forge" as string | null,
  state = connectedState(1, "1", [], forgeId) as ServerState,
} = {}) {
  const local = localSummary(connectedState(1), { name: "studio" });
  const forge = sshSummary(forgeId, name, state);
  const machines = fakeMachines([local, forge]);
  const a = fakeServer(local.state, true);
  const b = fakeServer(state, true);
  machines.part.server = (id) => (id === "local" ? a.server : b.server);
  const desktop = { machines: machines.part, server: a.server };
  const { user } = renderApp({ workspace: createWorkspace(desktop), desktop });
  await waitFor(() => expect(a.waiting()).toContain("directory.subscribe"));
  const directory = { epoch: "e", seq: 1, reset: true };
  await act(async () => {
    a.subscribed(1, { ...directory, entities: named(1, "studio", "studio") });
    if (state.state === "connected")
      b.subscribed(1, { ...directory, entities: named(1, name, hostName) });
  });
  return { user, machines, a, b };
}

type User = Awaited<ReturnType<typeof start>>["user"];

async function openRename(user: User, name: string, ssh = true) {
  act(() => openSettings("connections"));
  const page = within(await screen.findByRole("dialog", { name: "Connections" }));
  if (ssh) {
    await user.click(page.getByRole("button", { name: `Actions for ${name}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename…" }));
  } else {
    await user.click(
      within(page.getByRole("group", { name })).getByRole("button", { name: "Rename…" }),
    );
  }
  return within(await screen.findByRole("dialog", { name: `Rename ${name}` }));
}

const updates = (fake: ReturnType<typeof fakeServer>) =>
  fake.requests.filter((request) => request.method === "settings.update").map((r) => r.params);

test("renames a connection on its own server, and keeps its link", async () => {
  const { user, a, b, machines } = await start();
  const dialog = await openRename(user, "forge");
  expect(
    dialog.getByText("Shown on every device that connects to it. The host name does not change."),
  ).toBeTruthy();
  const field = dialog.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
  expect([field.value, field.placeholder]).toEqual(["", "forge"]);
  await user.type(field, " Build box ");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(updates(b)).toEqual([{ displayName: "Build box" }]);
  expect(updates(a)).toEqual([]);
  await act(async () => b.replyTo("settings.update", result({})));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Rename/ })).toBeNull());
  for (const link of ["save", "connect", "disconnect", "retry"] as const)
    expect(machines.mocks[link]).not.toHaveBeenCalled();
});

test("renames the local connection on the local server", async () => {
  const { user, a, b } = await start();
  const dialog = await openRename(user, "studio", false);
  await user.type(dialog.getByRole("textbox", { name: "Name" }), "Desk{Enter}");
  expect(updates(a)).toEqual([{ displayName: "Desk" }]);
  expect(updates(b)).toEqual([]);
});

test("an empty name restores the host name", async () => {
  const { user, b } = await start({ name: "Build box" });
  const dialog = await openRename(user, "Build box");
  const field = dialog.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
  expect([field.value, field.placeholder]).toEqual(["Build box", "forge"]);
  await user.clear(field);
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(updates(b)).toEqual([{ displayName: "" }]);
});

test.each([
  ["a".repeat(65), messages.nameLong],
  ["a\u0007b", messages.nameControl],
])("refuses %j", async (value, message) => {
  const { user, b } = await start();
  const dialog = await openRename(user, "forge");
  await user.click(dialog.getByRole("textbox", { name: "Name" }));
  await user.paste(value);
  expect(dialog.getByText(message)).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  await user.keyboard("{Enter}");
  expect(updates(b)).toEqual([]);
});

test("shows what the server refused, and stays open", async () => {
  const { user, b } = await start();
  const dialog = await openRename(user, "forge");
  await user.type(dialog.getByRole("textbox", { name: "Name" }), "Box{Enter}");
  await act(async () =>
    b.replyTo("settings.update", {
      outcome: "error",
      code: "invalid_params",
      message: "refused",
    } as never),
  );
  expect(dialog.getByText(/refused/)).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);
});

test.each<[string, Parameters<typeof start>[0], string]>([
  [
    "a connection that is off",
    {
      state: sshState(forgeId, {
        state: "unavailable",
        message: "m",
        connectedBefore: true,
      }) as ServerState,
    },
    "Connect to rename it.",
  ],
  [
    "a server without display names",
    { hostName: null },
    "Update the server on forge to rename it.",
  ],
  [
    "a server too old to connect to",
    { state: sshState(forgeId, { state: "not-installed", reason: "old" }) as ServerState },
    "Update the server on forge to rename it.",
  ],
])("says why %s cannot be renamed", async (_name, options, text) => {
  const { user } = await start(options);
  const dialog = await openRename(user, "forge");
  expect(dialog.getByRole("status").textContent).toBe(text);
  expect(dialog.queryByRole("textbox")).toBeNull();
  expect(dialog.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
});

test("a client without saved connections renames its one server", async () => {
  const fake = fakeServer(connectedState(1), true);
  const { user } = renderApp({
    source: createServerSource(fake.server),
    desktop: { server: fake.server },
  });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () =>
    fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: named(1, "forge", "forge") }),
  );
  act(() => openSettings("connections"));
  await user.click(await screen.findByRole("button", { name: "Rename…" }));
  const dialog = within(await screen.findByRole("dialog", { name: /^Rename/ }));
  await user.type(dialog.getByRole("textbox", { name: "Name" }), "Box{Enter}");
  expect(updates(fake)).toEqual([{ displayName: "Box" }]);
});
