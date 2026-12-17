import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop/desktop";
import { noMachine } from "../desktop/server";
import { SetupDialog } from "./SetupDialog";
import { createWorkspace } from "./workspace";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { fakeServer } from "../test/server";

const heading = "Add a connection";
const host = () => screen.getByRole("textbox", { name: "Host" });
const button = (label: string) => screen.getByRole("button", { name: label });
const app = { version: "0.0.1+abc" };

test("waits for the first list, keeps the store warning and lets the person add, cancel and reopen", async () => {
  const machines = fakeMachines([], { storeProblem: "The saved connections could not be read." });
  const pending = deferred<never[]>();
  machines.part.list = () => pending.promise;
  const desktop = readDesktop({
    platform: "windows",
    localServer: false,
    sshMultiplexing: false,
    app,
    server: {
      ...fakeServer(noMachine).server,
      getState: (id: string) => machines.part.server(id).getState(),
      dropUpload: vi.fn(),
    },
    machines: machines.part,
  });
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  expect(screen.queryByRole("heading", { name: heading })).toBeNull();
  expect(workspace.source.getConnection()).toMatchObject({ source: "server", state: noMachine });
  await act(async () => machines.set([]));
  expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
  expect(
    screen.getByText("Whaleshark on Windows works with servers on your other computers over SSH."),
  ).toBeTruthy();
  expect(screen.getByText("The saved connections could not be read.")).toBeTruthy();
  expect(document.activeElement).toBe(host());
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(button("Add a connection…"));
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(host());
  await user.click(button("Cancel"));
  expect(document.activeElement).toBe(button("Add a connection…"));
  await user.click(button("Add a connection…"));
  await user.type(host(), "forge.test");
  machines.mocks.save.mockResolvedValueOnce({ ok: false, message: "Write failed" });
  await user.click(button("Save"));
  expect(screen.getByRole("alert").textContent).toBe("Write failed");
  machines.mocks.save.mockImplementationOnce(async () => {
    machines.set([sshSummary(forgeId, "Forge", undefined, { selection: 2, route: 1 })]);
    return { ok: true, id: forgeId };
  });
  await user.click(button("Save"));
  await waitFor(() => expect(screen.queryByText(heading)).toBeNull());
  expect(workspace.source.getState()?.machines.map((machine) => machine.name)).toEqual(["Forge"]);
  await act(async () => pending.resolve([]));
  expect(screen.queryByText(heading)).toBeNull();
  await act(async () => machines.set([]));
  expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/This computer|Sample data|Pair Android/);
});

test("removing the last connection in Settings focuses Host when Settings closes", async () => {
  const forge = sshSummary(forgeId, "Forge", undefined, { selection: 1, route: 1 });
  const machines = fakeMachines([forge]);
  machines.mocks.remove.mockImplementationOnce(async (id) => {
    machines.set([]);
    return { ok: true, id };
  });
  const desktop = readDesktop({
    platform: "windows",
    localServer: false,
    server: { ...fakeServer(forge.state).server, dropUpload: vi.fn() },
    machines: machines.part,
  });
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  await waitFor(() => expect(workspace.source.getState()?.machines).toHaveLength(1));
  await user.click(button("Settings"));
  await user.click(button("Connections"));
  await user.click(button("Actions for Forge"));
  await user.click(await screen.findByRole("menuitem", { name: "Remove…" }));
  const confirm = within(await screen.findByRole("dialog", { name: "Remove Forge?" }));
  await user.click(confirm.getByRole("button", { name: "Remove" }));
  expect(machines.mocks.remove).toHaveBeenCalledExactlyOnceWith(forgeId);
  const settings = await screen.findByRole("dialog", { name: "Connections" });
  await user.click(within(settings).getByRole("button", { name: "Close" }));
  await screen.findByRole("heading", { name: heading });
  await waitFor(() => expect(document.activeElement).toBe(host()));
  await user.click(button("Settings"));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button("Settings")));
});

test.each([true, false])("About and Connections with local server %s", async (localServer) => {
  const machines = fakeMachines([localSummary(undefined, { selection: 1 })]);
  const desktop = readDesktop({
    localServer,
    app,
    server: { ...fakeServer().server, dropUpload: vi.fn() },
    machines: machines.part,
  });
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  await user.click(button("Settings"));
  const general = within(await screen.findByRole("dialog", { name: "General" }));
  await user.click(general.getByRole("button", { name: "About" }));
  const about = within(await screen.findByRole("dialog", { name: "About" }));
  expect(about.getByText("App version")).toBeTruthy();
  expect(about.getByText(app.version + " (development build)")).toBeTruthy();
  await user.click(about.getByRole("button", { name: "Connections" }));
  const page = within(await screen.findByRole("dialog", { name: "Connections" }));
  expect(!!page.queryByText("This computer")).toBe(localServer);
  expect(!!page.queryByText("App version")).toBe(localServer);
  expect(!!page.queryByText(app.version + " (development build)")).toBe(localServer);
  if (!localServer) {
    expect(page.queryByText(/Pair Android/)).toBeNull();
    await user.click(page.getByRole("button", { name: "Add a connection…" }));
    expect(await screen.findByRole("dialog", { name: "Add a connection" })).toBeTruthy();
  }
});

test("an unreadable list cannot switch the client to sample or local data", async () => {
  const machines = fakeMachines([]);
  const list = vi.fn(async () => {
    throw Error("failed");
  });
  const desktop = readDesktop({ localServer: false, machines: { ...machines.part, list } });
  const workspace = createWorkspace(desktop);
  renderApp({ desktop, workspace });
  expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
  expect(workspace.source.getConnection()).toMatchObject({ source: "server", state: noMachine });
  expect(workspace.source.getState()).toMatchObject({ machines: [], sessions: [], projects: [] });
});

test.each([true, false])(
  "Cancel gets focus and Escape closes the setup dialog with sharing %s",
  async (sshMultiplexing) => {
    const user = userEvent.setup();
    const close = vi.fn(),
      choose = vi.fn();
    render(
      <SetupDialog
        name="Box"
        sshMultiplexing={sshMultiplexing}
        action="update"
        local={false}
        exception={false}
        info={{ current: "1.0.0", version: "2.0.0" }}
        close={close}
        choose={choose}
      />,
    );
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    await user.keyboard("{Escape}");
    expect(close).toHaveBeenCalledOnce();
    expect(choose).not.toHaveBeenCalled();
  },
);
