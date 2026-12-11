import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import type { ServerState } from "../desktop/server";
import { createServerSource } from "../sessions/server-source";
import { resetOverlays } from "../shell/overlays";
import { renderApp } from "../test/app";
import {
  anvilId,
  connectedState,
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
} from "../test/machines";
import { fakeServer } from "../test/server";
import type { MachineSummary, MachineView } from "./interface";
import { resetMachineMemory } from "./memory";
import { setPickerOpen } from "./picker";

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  resetMachineMemory();
  resetOverlays();
  setPickerOpen(false);
});

afterEach(() => {
  setPickerOpen(false);
});

const forgeConnected = sshState(forgeId, {
  state: "connected",
  connection: 1,
  server: { name: "whaleshark-server", version: "0.7.0" },
  protocol: 1,
  features: [],
});

async function renderDesktop(
  list: MachineSummary[] = [localSummary(), sshSummary(forgeId, "Forge", forgeConnected)],
  options: { storeProblem?: string | null; view?: MachineView } = {},
) {
  const fake = fakeServer(connectedState(1));
  const machines = fakeMachines(list, options);
  const rendered = renderApp({
    source: createServerSource(fake.server),
    desktop: { server: fake.server, machines: machines.part },
  });
  await flush();
  return { ...rendered, fake, machines };
}

type User = ReturnType<typeof renderApp>["user"];

async function openPage(user: User) {
  await user.click(screen.getByRole("button", { name: /^Connections: / }));
  const page = within(await screen.findByRole("dialog", { name: "Connections" }));
  await flush();
  return page;
}

const row = (page: ReturnType<typeof within>, name: string) =>
  within(page.getByRole("group", { name }));

describe("the Connections page with machines", () => {
  test("has a row for this computer and each connection, in order, each a group named for its machine", async () => {
    const { user } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", forgeConnected),
      sshSummary(anvilId, "Anvil", undefined, { active: false }),
    ]);
    const page = await openPage(user);
    expect(page.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual([
      "This computer",
      "Forge",
      "Anvil",
    ]);
    expect(page.getByRole("button", { name: "Add a connection…" })).toBeTruthy();
  });

  test("shows a connection's state in words, its versions and how it connects", async () => {
    const { user, machines } = await renderDesktop();
    const page = await openPage(user);
    const forge = row(page, "Forge");
    expect(forge.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "State",
      "Connects as",
      "Server version",
      "Server protocol",
    ]);
    expect(forge.getByText("Connected")).toBeTruthy();
    expect(forge.getByText("ada@forge.example.com:22")).toBeTruthy();
    expect(forge.getByText("0.7.0")).toBeTruthy();
    expect(machines.mocks.describe).toHaveBeenCalledWith(forgeId);
    expect(machines.mocks.describe).toHaveBeenCalledTimes(1);
  });

  test("shows why `ssh -G` could not say how it connects", async () => {
    const { user } = await renderDesktop(undefined, { view: { error: "ssh -G failed" } });
    const page = await openPage(user);
    expect(row(page, "Forge").getByText("ssh -G failed")).toBeTruthy();
  });

  test("reads how it connects again when the connection is edited", async () => {
    const { user, machines } = await renderDesktop();
    await openPage(user);
    act(() =>
      machines.set([
        localSummary(),
        sshSummary(forgeId, "Forge", forgeConnected, { host: "other.example" }),
      ]),
    );
    await waitFor(() => expect(machines.mocks.describe).toHaveBeenCalledTimes(2));
    // A change of state alone does not ask again.
    act(() =>
      machines.set([
        localSummary(),
        sshSummary(
          forgeId,
          "Forge",
          { ...forgeConnected, socket: "ssh://x" },
          { host: "other.example" },
        ),
      ]),
    );
    await flush();
    expect(machines.mocks.describe).toHaveBeenCalledTimes(2);
  });

  test("shows the message of a state that has one", async () => {
    const needsPerson = sshState(forgeId, {
      state: "needs-person",
      reason: "auth",
      message: "ada@forge: Permission denied (publickey).",
    });
    const { user } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", needsPerson),
    ]);
    const page = await openPage(user);
    const forge = row(page, "Forge");
    expect(forge.getByText("Sign-in needed")).toBeTruthy();
    expect(forge.getByText("ada@forge: Permission denied (publickey).")).toBeTruthy();
  });

  test("says when the saved connections could not be read", async () => {
    const { user } = await renderDesktop([localSummary()], {
      storeProblem: "The saved connections could not be read.",
    });
    const page = await openPage(user);
    expect(page.getByText("The saved connections could not be read.")).toBeTruthy();
  });

  test("says nothing about the store when it was read", async () => {
    const { user } = await renderDesktop([localSummary()]);
    const page = await openPage(user);
    expect(page.queryByRole("status")).toBeNull();
  });

  test("shows this computer from its own state when another machine is chosen", async () => {
    const { user, fake } = await renderDesktop([
      localSummary(connectedState(1, "0.4.0")),
      sshSummary(forgeId, "Forge", forgeConnected),
    ]);
    act(() => fake.setState(forgeConnected));
    const page = await openPage(user);
    const local = row(page, "This computer");
    expect(local.getByText("Connected")).toBeTruthy();
    expect(local.getByText("0.4.0")).toBeTruthy();
    expect(local.queryByText("Machine name")).toBeNull();
    expect(row(page, "Forge").getByText("0.7.0")).toBeTruthy();
  });
});

describe("a connection's actions", () => {
  test("Connect, for a connection the app keeps no link to", async () => {
    const notConnected = sshState(forgeId, {
      state: "unavailable",
      message: "Not connected.",
      connectedBefore: false,
    });
    const { user, machines } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", notConnected, { active: false }),
    ]);
    const forge = row(await openPage(user), "Forge");
    expect(forge.getByText("Not connected")).toBeTruthy();
    expect(forge.queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(forge.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(forge.getByRole("button", { name: "Connect" }));
    expect(machines.mocks.connect).toHaveBeenCalledExactlyOnceWith(forgeId);
  });

  test("says the chosen machine is not connected once it is disconnected", async () => {
    const notConnected = sshState(forgeId, {
      state: "unavailable",
      message: "Not connected.",
      connectedBefore: false,
    });
    const { user, fake } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", notConnected, { active: false }),
    ]);
    act(() => fake.setState(notConnected));
    expect(screen.getByRole("button", { name: "Connections: Not connected" })).toBeTruthy();
    const forge = row(await openPage(user), "Forge");
    expect(forge.getByText("Not connected")).toBeTruthy();
    expect(forge.queryByText("Cannot reach the server")).toBeNull();
  });

  test("Disconnect, for a connection the app keeps a link to", async () => {
    const { user, machines } = await renderDesktop();
    const forge = row(await openPage(user), "Forge");
    expect(forge.queryByRole("button", { name: "Connect" })).toBeNull();
    await user.click(forge.getByRole("button", { name: "Disconnect" }));
    expect(machines.mocks.disconnect).toHaveBeenCalledExactlyOnceWith(forgeId);
  });

  const tryAgainStates: Array<[string, ServerState]> = [
    [
      "unavailable",
      sshState(forgeId, { state: "unavailable", message: "m", connectedBefore: false }),
    ],
    [
      "reconnecting",
      sshState(forgeId, { state: "unavailable", message: "m", connectedBefore: true }),
    ],
    ["not-installed", sshState(forgeId, { state: "not-installed", reason: "missing" })],
    ["old", sshState(forgeId, { state: "not-installed", reason: "old" })],
    ["needs-person", sshState(forgeId, { state: "needs-person", reason: "auth", message: "m" })],
  ];

  test.each(tryAgainStates)("Try again, when the state is %s", async (_name, state) => {
    const { user, machines } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", state),
    ]);
    const forge = row(await openPage(user), "Forge");
    await user.click(forge.getByRole("button", { name: "Try again" }));
    expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forgeId);
  });

  test.each<[string, ServerState]>([
    ["connecting", sshState(forgeId, { state: "connecting" })],
    ["connected", forgeConnected],
    ["not-running", sshState(forgeId, { state: "not-running", connectedBefore: false })],
    [
      "incompatible",
      sshState(forgeId, {
        state: "incompatible",
        server: { name: "whaleshark-server", version: "3.0.0" },
        serverProtocol: 2,
        appProtocol: 1,
      }),
    ],
  ])("no Try again, when the state is %s", async (_name, state) => {
    const { user } = await renderDesktop([localSummary(), sshSummary(forgeId, "Forge", state)]);
    const forge = row(await openPage(user), "Forge");
    expect(forge.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(forge.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  test("this computer has Try again unless it is connected, and no other action", async () => {
    const { user, machines, fake } = await renderDesktop([
      localSummary(sshState("local", { state: "not-running", connectedBefore: false })),
      sshSummary(forgeId, "Forge", forgeConnected),
    ]);
    act(() => fake.setState(forgeConnected));
    const local = row(await openPage(user), "This computer");
    expect(local.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(local.queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(local.queryByRole("button", { name: "Edit…" })).toBeNull();
    expect(local.queryByRole("button", { name: "Remove…" })).toBeNull();
    await user.click(local.getByRole("button", { name: "Try again" }));
    expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith("local");
  });

  test("Remove asks first, and Cancel leaves the connection", async () => {
    const { user, machines } = await renderDesktop();
    const forge = row(await openPage(user), "Forge");
    await user.click(forge.getByRole("button", { name: "Remove…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Remove Forge?" }));
    expect(
      dialog.getByText(
        "This ends the link and deletes the saved connection. Nothing changes on the machine.",
      ),
    ).toBeTruthy();
    expect(machines.mocks.remove).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove Forge?" })).toBeNull());
    expect(machines.mocks.remove).not.toHaveBeenCalled();
  });

  test("Remove, once confirmed, removes the connection and closes", async () => {
    const { user, machines } = await renderDesktop();
    const forge = row(await openPage(user), "Forge");
    await user.click(forge.getByRole("button", { name: "Remove…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Remove Forge?" }));
    await user.click(dialog.getByRole("button", { name: "Remove" }));
    expect(machines.mocks.remove).toHaveBeenCalledExactlyOnceWith(forgeId);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove Forge?" })).toBeNull());
  });

  test("Remove that the main process refuses says why, and stays open", async () => {
    const { user, machines } = await renderDesktop();
    machines.mocks.remove.mockResolvedValueOnce({
      ok: false,
      message: "No such connection.",
    });
    const forge = row(await openPage(user), "Forge");
    await user.click(forge.getByRole("button", { name: "Remove…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Remove Forge?" }));
    await user.click(dialog.getByRole("button", { name: "Remove" }));
    expect((await dialog.findByRole("alert")).textContent).toBe("No such connection.");
  });
});
