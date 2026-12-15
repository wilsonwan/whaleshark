import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { settingsEntityId, type Entity, type MachineIcon } from "@whaleshark/protocol";
import type { ServerState } from "../desktop/server";
import { createServerSource } from "../sessions/server-source";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { connectedState, fakeServer, result } from "../test/server";
import { messages } from "./fields";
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

test("renames a connection on its own server, and keeps its link", async () => {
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
});

test("renames the local connection on the local server", async () => {
  const { user, a, b } = await start();
  const dialog = await openIdentity(user, "studio");
  await user.type(dialog.getByRole("textbox", { name: "Name" }), "Desk{Enter}");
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

test.each([
  ["a".repeat(65), messages.nameLong],
  ["a\u0007b", messages.nameControl],
])("refuses %j", async (value, message) => {
  const { user, b } = await start();
  const dialog = await openIdentity(user, "forge");
  await user.click(dialog.getByRole("textbox", { name: "Name" }));
  await user.paste(value);
  expect(dialog.getByText(message)).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  await user.keyboard("{Enter}");
  expect(updates(b)).toEqual([]);
});

test("shows what the server refused, and stays open", async () => {
  const { user, b } = await start();
  const dialog = await openIdentity(user, "forge");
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
    "Connect to change its name and icon.",
  ],
  [
    "a server without display names",
    { hostName: null },
    "Update the server on forge to change its name and icon.",
  ],
  [
    "a server too old to connect to",
    { state: sshState(forgeId, { state: "not-installed", reason: "old" }) as ServerState },
    "Update the server on forge to change its name and icon.",
  ],
])("says why %s cannot be renamed", async (_name, options, text) => {
  const { user } = await start(options);
  const dialog = await openIdentity(user, "forge");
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
  await user.click(await screen.findByRole("button", { name: /^Actions for/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Name and icon…" }));
  const dialog = within(await screen.findByRole("dialog", { name: /^Name and icon/ }));
  await user.type(dialog.getByRole("textbox", { name: "Name" }), "Box{Enter}");
  expect(updates(fake)).toEqual([{ displayName: "Box" }]);
});

const iconOf = (root: Element | null) => root?.querySelector("svg")?.getAttribute("class");
const rowIcon = async (name: string) => {
  act(() => openSettings("connections"));
  const page = within(await screen.findByRole("dialog", { name: "Connections" }));
  return iconOf(page.getByRole("group", { name }));
};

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

  test("is a desktop for this computer and a server elsewhere when nothing tells", async () => {
    await start();
    expect(await rowIcon("studio")).toContain("lucide-monitor");
    expect(await rowIcon("forge")).toContain("lucide-server");
  });

  test("is the last one seen while the connection is off", async () => {
    await start({
      state: sshState(forgeId, {
        state: "unavailable",
        message: "m",
        connectedBefore: true,
      }) as ServerState,
      savedIcon: "workstation",
    });
    expect(await rowIcon("forge")).toContain("lucide-pc-case");
  });

  test("follows a change made on another device", async () => {
    const { b } = await start();
    expect(await rowIcon("forge")).toContain("lucide-server");
    await act(async () =>
      b.changed(1, "e", 1, 2, named(2, "forge", "forge", { icon: "container" })),
    );
    await waitFor(async () => expect(await rowIcon("forge")).toContain("lucide-container"));
  });
});
