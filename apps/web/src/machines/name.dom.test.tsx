import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { chooseScope } from "../settings/scope";
import { openSettings, type SettingsPage } from "../shell/overlays";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { connectedState, fakeServer } from "../test/server";
import { inSentence } from "./name";
import { openPicker } from "./picker";
import { createWorkspace } from "./workspace";

const directory = {
  epoch: "e",
  seq: 1,
  reset: true,
  entities: [{ kind: "project" as const, id: "p", seq: 1, data: { name: "reef", path: "/reef" } }],
};

async function start(name: string) {
  const local = localSummary(connectedState(1), { name });
  const forge = sshSummary(forgeId, "Forge", connectedState(1, "1", [], forgeId));
  const machines = fakeMachines([local, forge]);
  const a = fakeServer(local.state, true);
  const b = fakeServer(forge.state, true);
  machines.part.server = (id) => (id === "local" ? a.server : b.server);
  const desktop = { machines: machines.part, server: a.server };
  const { user } = renderApp({ workspace: createWorkspace(desktop), desktop });
  await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
  await act(async () => {
    a.subscribed(1, directory);
    b.subscribed(1, { ...directory, entities: [] });
  });
  return { user, machines, forge, local };
}

async function page(name: SettingsPage) {
  act(() => openSettings(name));
  return screen.findByRole("dialog");
}

const items = () =>
  screen.getAllByRole("menuitem", { name: /^Connection: / }).map((item) => item.textContent);

test("only a stand-in for a name changes inside a sentence", () => {
  expect(["This computer", "This server", "Studio"].map(inSentence)).toEqual([
    "this computer",
    "this server",
    "Studio",
  ]);
});

test("the picker names each machine by its name alone", async () => {
  await start("desk");
  act(openPicker);
  await screen.findByRole("menuitem", { name: "Connection: desk, Connected" });
  expect(items()).toEqual(["desk · Connected", "Forge · Connected"]);
});

test("the picker shows the stand-in until the name is known", async () => {
  const { machines, local, forge } = await start("This computer");
  act(openPicker);
  await screen.findByRole("menuitem", { name: "Connection: This computer, Connected" });
  act(() => machines.set([{ ...local, name: "Studio" }, forge]));
  expect(items()).toEqual(["Studio · Connected", "Forge · Connected"]);
});

test("Settings name the machine in captions, on project rows and under Connections", async () => {
  await start("desk");
  const projects = await page("projects");
  act(() => chooseScope("local"));
  expect(within(projects).getByRole("combobox", { name: "Applies to" }).textContent).toBe("desk");
  expect(projects.textContent).toContain("reef · On desk");
  expect(within(projects).getByRole("button", { name: "Add project on desk" })).toBeTruthy();
  const connections = within(await page("connections"));
  expect(connections.getByRole("group", { name: "desk" }).querySelector("span")!.textContent).toBe(
    "deskLocal",
  );
  expect(connections.getByRole("group", { name: "Forge" }).querySelector("span")!.textContent).toBe(
    "Forge",
  );
});

test("a name that arrives late replaces the stand-in everywhere at once", async () => {
  const { machines, local, forge } = await start("This computer");
  const projects = await page("projects");
  act(() => chooseScope("local"));
  const scope = () => within(projects).getByRole("combobox", { name: "Applies to" }).textContent;
  expect(scope()).toBe("This computer");
  expect(projects.textContent).toContain("reef · On this computer");
  act(() => machines.set([{ ...local, name: "desk" }, forge]));
  await waitFor(() => expect(projects.textContent).toContain("reef · On desk"));
  expect(scope()).toBe("desk");
  expect(projects.textContent).not.toContain("this computer");
});

test("a plain browser marks no machine as the local one", async () => {
  renderApp({ workspace: createWorkspace({}) });
  act(openPicker);
  await screen.findByRole("menuitem", { name: "Connection: workstation, Connected" });
  expect(document.body.textContent).not.toContain("This computer");
  const connections = within(await page("connections"));
  expect(connections.queryByText("Local")).toBeNull();
});
