import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { settingsEntityId, type Entity, type MachineIcon } from "@whaleshark/protocol";
import type { ServerState } from "../desktop/server";
import { createServerSource } from "../sessions/server-source";
import { chooseScope } from "../settings/scope";
import { openSettings, type SettingsPage } from "../shell/overlays";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { connectedState, fakeServer, result } from "../test/server";
import { messages } from "./fields";
import { inSentence } from "./name";
import { createWorkspace } from "./workspace";

interface Icons {
  icon?: string;
  detectedIcon?: string;
}

const named = (
  seq: number,
  name: string,
  hostName: string | null,
  icons: Icons = { icon: "" },
): Entity[] => [
  { kind: "machine", id: "m", seq, data: { name, ...(hostName && { hostName, ...icons }) } },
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
  icons = { icon: "" } as Icons,
  savedIcon = undefined as MachineIcon | undefined,
} = {}) {
  const local = localSummary(connectedState(1), { name: "studio" });
  const forge = sshSummary(forgeId, name, state, savedIcon && { icon: savedIcon });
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
      b.subscribed(1, { ...directory, entities: named(1, name, hostName, icons) });
  });
  return { user, machines, a, b };
}

type User = Awaited<ReturnType<typeof start>>["user"];

async function openIdentity(user: User, name: string) {
  act(() => openSettings("connections"));
  const page = within(await screen.findByRole("dialog", { name: "Connections" }));
  await user.click(page.getByRole("button", { name: `Actions for ${name}` }));
  await user.click(await screen.findByRole("menuitem", { name: "Name and icon…" }));
  return within(await screen.findByRole("dialog", { name: `Name and icon of ${name}` }));
}

const updates = (fake: ReturnType<typeof fakeServer>) =>
  fake.requests.filter((request) => request.method === "settings.update").map((r) => r.params);

const iconOf = (root: Element | null) => root?.querySelector("svg")?.getAttribute("class");
const rowIcon = async (name: string) => {
  act(() => openSettings("connections"));
  const page = within(await screen.findByRole("dialog", { name: "Connections" }));
  return iconOf(page.getByRole("group", { name }));
};

test("renames a connection on its own server and the local one on the local server, and keeps the link", async () => {
  const { user, a, b, machines } = await start();
  const dialog = await openIdentity(user, "forge");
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
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Name and icon/ })).toBeNull());
  for (const link of ["save", "connect", "disconnect", "retry"] as const)
    expect(machines.mocks[link]).not.toHaveBeenCalled();
  const local = await openIdentity(user, "studio");
  await user.type(local.getByRole("textbox", { name: "Name" }), "Desk{Enter}");
  expect(updates(a)).toEqual([{ displayName: "Desk" }]);
  expect(updates(b)).toEqual([]);
});

test("an empty name restores the host name", async () => {
  const { user, b } = await start({ name: "Build box" });
  const dialog = await openIdentity(user, "Build box");
  const field = dialog.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
  expect([field.value, field.placeholder]).toEqual(["Build box", "forge"]);
  await user.clear(field);
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(updates(b)).toEqual([{ displayName: "" }]);
});

test("refuses a long name or a control character, and shows what the server refused", async () => {
  const { user, b } = await start();
  const dialog = await openIdentity(user, "forge");
  const field = dialog.getByRole("textbox", { name: "Name" });
  for (const [value, message] of [
    ["a".repeat(65), messages.nameLong],
    ["a\u0007b", messages.nameControl],
  ]) {
    await user.clear(field);
    await user.paste(value!);
    expect(dialog.getByText(message!)).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    await user.keyboard("{Enter}");
    expect(updates(b)).toEqual([]);
  }
  await user.clear(field);
  await user.type(field, "Box{Enter}");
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

test("a connection that is off keeps its last icon and says it must connect to be renamed", async () => {
  const { user } = await start({
    state: sshState(forgeId, {
      state: "unavailable",
      message: "m",
      connectedBefore: true,
    }) as ServerState,
    savedIcon: "workstation",
  });
  expect(await rowIcon("forge")).toContain("lucide-pc-case");
  const dialog = await openIdentity(user, "forge");
  expect(dialog.getByRole("status").textContent).toBe("Connect to change its name and icon.");
  expect(dialog.queryByRole("textbox")).toBeNull();
  expect(dialog.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
});

test("a server without display names says to update it", async () => {
  const { user } = await start({ hostName: null });
  const dialog = await openIdentity(user, "forge");
  expect(dialog.getByRole("status").textContent).toBe(
    "Update the server on forge to change its name and icon.",
  );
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
  await user.click(await screen.findByRole("button", { name: /^Actions for/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Name and icon…" }));
  const dialog = within(await screen.findByRole("dialog", { name: /^Name and icon/ }));
  await user.type(dialog.getByRole("textbox", { name: "Name" }), "Box{Enter}");
  expect(updates(fake)).toEqual([{ displayName: "Box" }]);
});

describe("the icon", () => {
  test("is chosen with the arrow keys, and saved with the name at once", async () => {
    const { user, b } = await start({ icons: { icon: "", detectedIcon: "mini-pc" } });
    const dialog = await openIdentity(user, "forge");
    const icons = dialog.getByRole("radiogroup", { name: "Icon" });
    const automatic = within(icons).getByRole("radio", { name: "Automatic (Mini PC)" });
    expect(automatic.getAttribute("aria-checked")).toBe("true");
    expect(
      within(icons)
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label")),
    ).toEqual([
      "Automatic (Mini PC)",
      "Server",
      "Cloud",
      "Desktop",
      "Laptop",
      "Mini PC",
      "Workstation",
      "Linux",
      "Raspberry Pi or other board",
      "Container",
    ]);
    await user.type(dialog.getByRole("textbox", { name: "Name" }), "Box");
    await user.tab();
    expect(document.activeElement).toBe(automatic);
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(within(icons).getByRole("radio", { name: "Cloud" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(updates(b)).toEqual([{ displayName: "Box", displayIcon: "cloud" }]);
  });

  test("goes back to the detected one", async () => {
    const { user, b } = await start({ icons: { icon: "linux", detectedIcon: "cloud" } });
    const dialog = await openIdentity(user, "forge");
    expect(dialog.getByRole("radio", { name: "Linux" }).getAttribute("aria-checked")).toBe("true");
    await user.click(dialog.getByRole("radio", { name: "Automatic (Cloud)" }));
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(updates(b)).toEqual([{ displayName: "", displayIcon: "" }]);
  });

  test("of an unknown name shows the detected one, and is left alone by a rename", async () => {
    const { user, b } = await start({ icons: { icon: "toaster", detectedIcon: "laptop" } });
    await waitFor(async () => expect(await rowIcon("forge")).toContain("lucide-laptop"));
    const dialog = await openIdentity(user, "forge");
    for (const radio of dialog.getAllByRole("radio"))
      expect(radio.getAttribute("aria-checked")).toBe("false");
    await user.type(dialog.getByRole("textbox", { name: "Name" }), "Box{Enter}");
    expect(updates(b)).toEqual([{ displayName: "Box" }]);
  });

  test("is a desktop for this computer and a server elsewhere when nothing tells, and follows a change made on another device", async () => {
    const { b } = await start();
    expect(await rowIcon("studio")).toContain("lucide-monitor");
    expect(await rowIcon("forge")).toContain("lucide-server");
    await act(async () =>
      b.changed(1, "e", 1, 2, named(2, "forge", "forge", { icon: "container" })),
    );
    await waitFor(async () => expect(await rowIcon("forge")).toContain("lucide-container"));
  });
});

describe("the machine's name in the app", () => {
  const projectDirectory = {
    epoch: "e",
    seq: 1,
    reset: true,
    entities: [
      { kind: "project" as const, id: "p", seq: 1, data: { name: "reef", path: "/reef" } },
    ],
  };

  async function startNamed(name: string) {
    const local = localSummary(connectedState(1), { name });
    const forge = sshSummary(forgeId, "Forge", connectedState(1, "1", [], forgeId));
    const machines = fakeMachines([local, forge]);
    const a = fakeServer(local.state, true);
    const b = fakeServer(forge.state, true);
    machines.part.server = (id) => (id === "local" ? a.server : b.server);
    const desktop = { machines: machines.part, server: a.server };
    renderApp({ workspace: createWorkspace(desktop), desktop });
    await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
    await act(async () => {
      a.subscribed(1, projectDirectory);
      b.subscribed(1, { ...projectDirectory, entities: [] });
    });
    return { machines, forge, local };
  }

  async function page(name: SettingsPage) {
    act(() => openSettings(name));
    return screen.findByRole("dialog");
  }

  test("only a stand-in for a name changes inside a sentence", () => {
    expect(["This computer", "This server", "Studio"].map(inSentence)).toEqual([
      "this computer",
      "this server",
      "Studio",
    ]);
  });

  test("Settings use the stand-in until the name arrives, then the name everywhere at once", async () => {
    const { machines, local, forge } = await startNamed("This computer");
    const projects = await page("projects");
    act(() => chooseScope("local"));
    const scope = () => within(projects).getByRole("combobox", { name: "Applies to" }).textContent;
    await waitFor(() => expect(scope()).toBe("This computer"));
    expect(projects.textContent).toContain("reef · On this computer");
    expect(within(projects).getByRole("button", { name: "Add project…" })).toBeTruthy();
    act(() => machines.set([{ ...local, name: "desk" }, forge]));
    await waitFor(() => expect(projects.textContent).toContain("reef · On desk"));
    expect(scope()).toBe("desk");
    expect(projects.textContent).not.toContain("this computer");
    const connections = within(await page("connections"));
    expect(connections.getByRole("group", { name: "desk" }).textContent).toContain("Local");
    expect(connections.getByRole("group", { name: "Forge" }).textContent).not.toContain("Local");
  });

  test("a plain browser marks no machine as the local one", async () => {
    renderApp({ workspace: createWorkspace({}) });
    expect(document.body.textContent).not.toContain("This computer");
    const connections = within(await page("connections"));
    expect(connections.queryByText("Local")).toBeNull();
  });
});
