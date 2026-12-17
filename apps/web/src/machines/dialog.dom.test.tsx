import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "vite-plus/test";
import type { Entity } from "@whaleshark/protocol";
import { currentView, getHistory, showView } from "../history/history";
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
import { fakeServer, machine as machineEntity } from "../test/server";
import { messages } from "./fields";
import type { MachineSummary } from "./interface";

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  resetOverlays();
});

async function renderDesktop(
  list: MachineSummary[] = [
    localSummary(),
    sshSummary(forgeId, "Forge", undefined, {
      user: "ada",
      port: 2222,
      identityFile: "~/.ssh/forge",
      connectAtStart: false,
    }),
  ],
  sshMultiplexing?: boolean,
) {
  const fake = fakeServer(connectedState(1));
  const machines = fakeMachines(list);
  const rendered = renderApp({
    source: createServerSource(fake.server),
    desktop: { server: fake.server, machines: machines.part, sshMultiplexing },
  });
  await flush();
  return { ...rendered, fake, machines };
}

type User = ReturnType<typeof renderApp>["user"];

async function openAddDialog(user: User) {
  await user.click(screen.getByRole("button", { name: /^Connections: / }));
  const page = within(await screen.findByRole("dialog", { name: "Connections" }));
  await user.click(page.getByRole("button", { name: "Add a connection…" }));
  return within(await screen.findByRole("dialog", { name: "Add a connection" }));
}

async function openEditDialog(user: User, name = "Forge") {
  const open = screen.queryByRole("dialog", { name: "Connections" });
  if (!open) await user.click(screen.getByRole("button", { name: /^Connections: / }));
  const page = within(await screen.findByRole("dialog", { name: "Connections" }));
  await user.click(page.getByRole("button", { name: `Actions for ${name}` }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit…" }));
  return within(await screen.findByRole("dialog", { name: "Edit connection" }));
}

function describedBy(field: HTMLElement) {
  const id = field.getAttribute("aria-describedby");
  return id ? document.getElementById(id)?.textContent : undefined;
}

const saveButton = (dialog: ReturnType<typeof within>) =>
  dialog.getByRole("button", { name: "Save" });

test.each([true, false])(
  "identity example, error and save with sharing %s",
  async (sshMultiplexing) => {
    const { user } = await renderDesktop(undefined, sshMultiplexing);
    const dialog = await openEditDialog(user);
    const field = dialog.getByRole("textbox", { name: "Identity file" });
    const windows = !sshMultiplexing;
    expect(field.getAttribute("placeholder")).toBe(
      windows ? "C:\\Users\\me\\.ssh\\id_ed25519" : "From your SSH configuration",
    );
    await user.clear(field);
    await user.type(field, windows ? "/id" : "C:\\id");
    expect(describedBy(field)).toBe(windows ? messages.windowsIdentity : messages.identityFile);
    expect(saveButton(dialog).hasAttribute("disabled")).toBe(true);
    await user.clear(field);
    await user.type(field, windows ? "~\\keys\\id" : "/id");
    expect(describedBy(field)).toBeUndefined();
    expect(saveButton(dialog).hasAttribute("disabled")).toBe(false);
  },
);

describe("the connection dialog", () => {
  test("starts empty with placeholders and no error, shows an emptied host's error, and saves a host alone", async () => {
    const { user, machines } = await renderDesktop();
    const dialog = await openAddDialog(user);
    const host = dialog.getByRole("textbox", { name: "Host" });
    expect((host as HTMLInputElement).value).toBe("");
    expect(dialog.queryByRole("textbox", { name: "Name" })).toBeNull();
    for (const name of ["User", "Port", "Identity file"]) {
      expect(dialog.getByRole("textbox", { name }).getAttribute("placeholder")).toBe(
        "From your SSH configuration",
      );
    }
    const start = dialog.getByRole("switch", { name: "Connect when Whaleshark starts" });
    expect(start.getAttribute("aria-checked")).toBe("true");
    expect(dialog.queryByRole("alert")).toBeNull();
    expect(host.getAttribute("aria-describedby")).toBeNull();
    expect(saveButton(dialog).hasAttribute("disabled")).toBe(true);
    await user.type(host, "a");
    expect(describedBy(host)).toBeUndefined();
    expect(saveButton(dialog).hasAttribute("disabled")).toBe(false);
    await user.clear(host);
    expect(describedBy(host)).toBe(messages.hostEmpty);
    expect(saveButton(dialog).hasAttribute("disabled")).toBe(true);
    await user.type(host, "anvil.example");
    expect(describedBy(host)).toBeUndefined();
    expect(host.getAttribute("aria-invalid")).toBeNull();
    await user.click(saveButton(dialog));
    expect(machines.mocks.save).toHaveBeenCalledExactlyOnceWith({
      host: "anvil.example",
      connectAtStart: true,
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a connection" })).toBeNull(),
    );
  });

  test("shows one error under the field for each kind of bad value, and keeps Save off", async () => {
    const { user } = await renderDesktop();
    const dialog = await openAddDialog(user);
    const host = dialog.getByRole("textbox", { name: "Host" });
    await user.type(host, "good.example");
    for (const [label, value, message] of [
      ["Host", "-oProxyCommand=x", messages.hostDash],
      ["Host", "for ge", messages.host],
      ["User", "-ada", messages.user],
      ["Port", "70000", messages.port],
      ["Port", "ssh", messages.port],
      ["Identity file", "key", messages.identityFile],
    ] as const) {
      const field = dialog.getByRole("textbox", { name: label });
      await user.clear(field);
      await user.paste(value);
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(describedBy(field)).toBe(message);
      expect(saveButton(dialog).hasAttribute("disabled")).toBe(true);
      expect(dialog.getAllByText(message)).toHaveLength(1);
      await user.clear(field);
      if (label === "Host") await user.paste("good.example");
      expect(describedBy(field)).toBeUndefined();
    }
  });

  test("saves every field, with the port as a number and the switch as chosen", async () => {
    const { user, machines } = await renderDesktop();
    const dialog = await openAddDialog(user);
    await user.type(dialog.getByRole("textbox", { name: "Host" }), "anvil.example");
    await user.type(dialog.getByRole("textbox", { name: "User" }), "grace");
    await user.type(dialog.getByRole("textbox", { name: "Port" }), "2200");
    await user.type(dialog.getByRole("textbox", { name: "Identity file" }), "~/.ssh/anvil");
    await user.click(dialog.getByRole("switch", { name: "Connect when Whaleshark starts" }));
    await user.click(saveButton(dialog));
    expect(machines.mocks.save).toHaveBeenCalledExactlyOnceWith({
      host: "anvil.example",
      user: "grace",
      port: 2200,
      identityFile: "~/.ssh/anvil",
      connectAtStart: false,
    });
  });

  test("shows a refusal under the field it names until the field changes, and one naming no field as an alert", async () => {
    const { user, machines } = await renderDesktop();
    machines.mocks.save
      .mockResolvedValueOnce({
        ok: false,
        field: "host",
        message: "Use a host name from this computer's list.",
      })
      .mockResolvedValueOnce({ ok: false, message: "The connections could not be written." });
    const dialog = await openAddDialog(user);
    const host = dialog.getByRole("textbox", { name: "Host" });
    await user.type(host, "anvil");
    await user.click(saveButton(dialog));
    expect(await screen.findByText("Use a host name from this computer's list.")).toBeTruthy();
    expect(describedBy(host)).toBe("Use a host name from this computer's list.");
    expect(host.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Add a connection" })).toBeTruthy();
    await user.type(host, "2");
    expect(describedBy(host)).toBeUndefined();
    await user.click(saveButton(dialog));
    expect((await dialog.findByRole("alert")).textContent).toBe(
      "The connections could not be written.",
    );
  });

  test("refuses a new connection when 32 are saved, Cancel saves nothing, and one of them can still be edited", async () => {
    const entries = Array.from({ length: 32 }, (_, index) =>
      sshSummary(`a${String(index).padStart(11, "0")}`, `Box ${index}`),
    );
    const { user, machines } = await renderDesktop([localSummary(), ...entries]);
    let dialog = await openAddDialog(user);
    await user.type(dialog.getByRole("textbox", { name: "Host" }), "anvil");
    expect((await dialog.findByRole("alert")).textContent).toBe(messages.tooMany);
    expect(saveButton(dialog).hasAttribute("disabled")).toBe(true);
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a connection" })).toBeNull(),
    );
    expect(machines.mocks.save).not.toHaveBeenCalled();
    dialog = await openEditDialog(user, "Box 3");
    expect(dialog.queryByRole("alert")).toBeNull();
    await user.type(dialog.getByRole("textbox", { name: "Port" }), "22");
    expect(saveButton(dialog).hasAttribute("disabled")).toBe(false);
  });
});

describe("editing a connection", () => {
  test("starts from the saved fields, and saves them with the id", async () => {
    const { user, machines } = await renderDesktop();
    const dialog = await openEditDialog(user);
    expect(dialog.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect((dialog.getByRole("textbox", { name: "Host" }) as HTMLInputElement).value).toBe(
      "forge.example",
    );
    expect((dialog.getByRole("textbox", { name: "User" }) as HTMLInputElement).value).toBe("ada");
    expect((dialog.getByRole("textbox", { name: "Port" }) as HTMLInputElement).value).toBe("2222");
    expect((dialog.getByRole("textbox", { name: "Identity file" }) as HTMLInputElement).value).toBe(
      "~/.ssh/forge",
    );
    expect(
      dialog
        .getByRole("switch", { name: "Connect when Whaleshark starts" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    await user.clear(dialog.getByRole("textbox", { name: "Port" }));
    await user.click(saveButton(dialog));
    expect(machines.mocks.save).toHaveBeenCalledExactlyOnceWith({
      id: forgeId,
      host: "forge.example",
      user: "ada",
      identityFile: "~/.ssh/forge",
      connectAtStart: false,
    });
  });
});

describe("adding a connection", () => {
  const sessionOf = (id: string): Entity =>
    ({
      kind: "session",
      id,
      seq: 3,
      data: { project: "p1", agent: "fake", title: "", state: "idle", created: 1, lastActivity: 1 },
    }) as Entity;
  const directory = (...sessions: string[]) =>
    [
      machineEntity("this", 1),
      { kind: "project", id: "p1", seq: 2, data: { name: "One", path: "/code/one" } },
      ...sessions.map(sessionOf),
    ] as Entity[];

  test("remembers the open conversation, which the new machine's choice closes, and brings it back", async () => {
    const { user, fake, machines } = await renderDesktop();
    await act(async () => {
      fake.subscribed(1, { epoch: "e1", seq: 5, reset: true, entities: directory("s1") });
    });
    await flush();
    act(() => showView({ kind: "session", id: "s1" }));
    const dialog = await openAddDialog(user);
    await user.type(dialog.getByRole("textbox", { name: "Host" }), "anvil");
    await user.click(saveButton(dialog));
    await waitFor(() => expect(machines.mocks.save).toHaveBeenCalledOnce());
    act(() => fake.setState(sshState(anvilId, { state: "connecting" })));
    expect(currentView(getHistory())).toEqual({ kind: "new" });
    await user.click(await screen.findByRole("button", { name: "Close" }));
    act(() =>
      machines.set([
        localSummary(),
        sshSummary(anvilId, "anvil", sshState(anvilId, { state: "connecting" })),
      ]),
    );
    act(() => fake.setState(connectedState(2)));
    await act(async () => {
      fake.subscribed(2, { epoch: "e2", seq: 1, reset: true, entities: directory("s1") });
    });
    await flush();
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "s1" });
  });
});
