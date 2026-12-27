import { answeringOf } from "../requests";
import { closeMachineDrafts, draftFor, writeUnsent } from "../composer";
import { appVersionLabel, guideLink } from "../help";
import { placeNative } from "../shell/place-native";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { readDesktop, type Prompt } from "../desktop/desktop";
import { noMachine, type ServerState } from "../desktop/server";
import { deferred } from "../test/agents";
import { createServerSource } from "../sessions/server-source";
import { resetOverlays, openSettings, type SettingsPage } from "../shell/overlays";
import { renderApp } from "../test/app";
import {
  anvilId,
  connectedState,
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
  unfoldComputer,
} from "../test/machines";
import { fakeServer, result } from "../test/server";
import { type MachineSummary, type MachineView } from "./interface";
import { SetupDialog } from "./SetupDialog";
import { createWorkspace } from "./workspace";
import { type Entity, settingsEntityId, type MachineIcon } from "@whaleshark/protocol";
import { messages } from "./fields";
import { chooseScope } from "../settings/scope";
import { inSentence } from "./name";

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  resetOverlays();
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
  const page = within(await screen.findByRole("group", { name: "Connections" }));
  await flush();
  return page;
}

const row = (page: ReturnType<typeof within>, name: string) =>
  within(page.getByRole("group", { name }));

async function chooseAction(user: User, name: string, action: string) {
  await user.click(screen.getByRole("button", { name: `Actions for ${name}` }));
  await user.click(await screen.findByRole("menuitem", { name: action }));
}

const kilnId = "c0ffee000000";
const dialId = "d1a100000000";
const emberId = "e0be00000000";
const flintId = "f11e00000000";

describe("the Connections page with machines", () => {
  test("says quietly that the hub leads to a computer, and only while it does", async () => {
    const there = connectedState(4, "1.0.0", [], forgeId);
    const { user, machines } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", { ...there, throughHub: true } as typeof there),
    ]);
    const page = await openPage(user);
    expect(row(page, "Forge").getByText("Connected")).toBeTruthy();
    expect(row(page, "Forge").getByText("forge.example, through the hub")).toBeTruthy();
    await act(async () => machines.set([localSummary(), sshSummary(forgeId, "Forge", there)]));
    expect(row(page, "Forge").getByText("forge.example, over SSH")).toBeTruthy();
  });

  test("shows each way to a computer, and which one is in use", async () => {
    const ways: MachineSummary["ways"] = [
      { kind: "named", name: "forge" },
      { kind: "local", address: "192.168.1.5", port: 22 },
      { kind: "tailnet", address: "fd7a:115c:a1e0::5", port: 2222, inUse: true },
    ];
    const { user } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", forgeConnected, { ways }),
    ]);
    await openPage(user);
    const shown = unfoldComputer("Forge")
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(shown).toContainEqual(["forge", "Address not known"]);
    expect(shown).toContainEqual(["Local network", "192.168.1.5"]);
    expect(shown).toContainEqual(["Tailscale", "[fd7a:115c:a1e0::5]:2222In use"]);
  });

  test("lists this computer and each connection in order, with its state, versions and how it connects", async () => {
    const { user, machines } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", forgeConnected),
      sshSummary(anvilId, "Anvil", undefined, { active: false, user: "sam", port: 2222 }),
    ]);
    const page = await openPage(user);
    expect(page.getAllByRole("heading", { name: "Connections" })).toHaveLength(1);
    const list = within(page.getByRole("region", { name: "Computers" }));
    expect(list.getByRole("button", { name: "Add a connection…" })).toBeTruthy();
    expect(
      page
        .getAllByRole("group")
        .map((group) => group.getAttribute("aria-label"))
        .filter((name) => name !== null),
    ).toEqual(["This computer", "Forge", "Anvil"]);
    expect(page.queryByRole("status")).toBeNull();
    expect(row(page, "Forge").getByText("Connected")).toBeTruthy();
    expect(row(page, "Forge").queryAllByRole("term")).toEqual([]);
    expect(row(page, "Forge").getByText("forge.example, over SSH")).toBeTruthy();
    expect(row(page, "Anvil").getByText("sam@anvil.example:2222, over SSH")).toBeTruthy();
    expect(row(page, "This computer").queryByText(/over SSH/)).toBeNull();
    expect(row(page, "Anvil").getByText("Not connected")).toBeTruthy();
    const forge = unfoldComputer("Forge");
    await flush();
    expect(forge.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "Connects as",
      "Server version",
      "Settings",
    ]);
    expect(forge.getByText("Connected")).toBeTruthy();
    expect(forge.getByText("ada@forge.example.com:22")).toBeTruthy();
    expect(forge.getByText("0.7.0")).toBeTruthy();
    expect(machines.mocks.describe).toHaveBeenCalledWith(forgeId);
    expect(forge.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(forge.queryByRole("button", { name: "Try again" })).toBeNull();
    await chooseAction(user, "Forge", "Disconnect");
    expect(machines.mocks.disconnect).toHaveBeenCalledExactlyOnceWith(forgeId);
  });

  test("says why `ssh -G` could not say how it connects, and that the store could not be read", async () => {
    const { user } = await renderDesktop(undefined, {
      view: { error: "ssh -G failed" },
      storeProblem: "The saved connections could not be read.",
    });
    const page = await openPage(user);
    expect(await unfoldComputer("Forge").findByText("ssh -G failed")).toBeTruthy();
    expect(page.getByText("The saved connections could not be read.")).toBeTruthy();
  });
});

describe("a connection's actions", () => {
  test("Connect, for a connection the app keeps no link to, and the chosen one says it is not connected", async () => {
    const notConnected = sshState(forgeId, {
      state: "unavailable",
      message: "Not connected.",
      connectedBefore: false,
    });
    const { user, machines, fake } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", notConnected, { active: false }),
    ]);
    act(() => fake.setState(notConnected));
    expect(screen.getByRole("button", { name: "Connections: Not connected" })).toBeTruthy();
    const forge = row(await openPage(user), "Forge");
    expect(forge.getByText("Not connected")).toBeTruthy();
    expect(forge.queryByText("Cannot be reached")).toBeNull();
    expect(forge.queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(forge.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(forge.getByRole("button", { name: "Connect" }));
    expect(machines.mocks.connect).toHaveBeenCalledExactlyOnceWith(forgeId);
  });

  test("the one button retries the right machine, and there is no Try again while connecting or when a version does not fit", async () => {
    const { user, machines } = await renderDesktop([
      localSummary(),
      sshSummary(
        forgeId,
        "Forge",
        sshState(forgeId, {
          state: "needs-person",
          reason: "auth",
          message: "ada@forge: Permission denied (publickey).",
        }),
      ),
      sshSummary(anvilId, "Anvil", sshState(anvilId, { state: "not-installed", reason: "old" })),
      sshSummary(
        kilnId,
        "Kiln",
        sshState(kilnId, { state: "unavailable", message: "m", connectedBefore: true }),
      ),
      sshSummary(dialId, "Dial", sshState(dialId, { state: "connecting" })),
      sshSummary(
        emberId,
        "Ember",
        sshState(emberId, { state: "not-running", connectedBefore: false }),
      ),
      sshSummary(
        flintId,
        "Flint",
        sshState(flintId, {
          state: "incompatible",
          server: { name: "whaleshark-server", version: "3.0.0" },
          serverProtocol: 2,
          appProtocol: 1,
        }),
      ),
    ]);
    const page = await openPage(user);
    for (const name of ["Dial", "Flint"])
      expect(row(page, name).queryByRole("button", { name: "Try again" })).toBeNull();
    const forge = row(page, "Forge");
    expect(forge.getByText("Needs you to sign in")).toBeTruthy();
    expect(forge.queryByText(/Permission denied/)).toBeNull();
    expect(unfoldComputer("Forge").getByText(/Permission denied/)).toBeTruthy();
    await user.click(forge.getByRole("button", { name: "Sign in" }));
    await user.click(row(page, "Anvil").getByRole("button", { name: "Try again" }));
    await user.click(row(page, "Kiln").getByRole("button", { name: "Try again" }));
    await user.click(row(page, "Ember").getByRole("button", { name: "Try again" }));
    expect(machines.mocks.retry.mock.calls).toEqual([[forgeId], [anvilId], [kilnId], [emberId]]);
  });

  test("this computer shows its own state, has Try again unless it is connected, and only a name and icon to change", async () => {
    const { user, machines, fake } = await renderDesktop([
      localSummary(sshState("local", { state: "not-running", connectedBefore: false })),
      sshSummary(forgeId, "Forge", forgeConnected),
    ]);
    act(() => fake.setState(forgeConnected));
    const page = await openPage(user);
    const local = row(page, "This computer");
    expect(unfoldComputer("Forge").getByText("0.7.0")).toBeTruthy();
    expect(local.queryByText("Host name")).toBeNull();
    expect(local.queryByRole("button", { name: "Connect" })).toBeNull();
    await user.click(local.getByRole("button", { name: "Actions for This computer" }));
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
      "Name and icon…",
      "Check the connection…",
    ]);
    await user.keyboard("{Escape}");
    await user.click(local.getByRole("button", { name: "Try again" }));
    expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith("local");
  });

  test("Check the connection goes step by step and says which one fails and what to do", async () => {
    const { user, machines } = await renderDesktop([
      localSummary(),
      sshSummary(
        forgeId,
        "Forge",
        sshState(forgeId, { state: "unavailable", message: "Timed out", connectedBefore: false }),
      ),
    ]);
    await openPage(user);
    await chooseAction(user, "Forge", "Check the connection…");
    const dialog = within(
      await screen.findByRole("dialog", { name: "Check the connection to Forge" }),
    );
    expect(await dialog.findByText("The step that fails: Reach forge.example.")).toBeTruthy();
    const steps = within(dialog.getByRole("list", { name: "Steps" }))
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label"));
    expect(steps).toEqual([
      "SSH on this computer: Passed",
      "Find forge.example: Passed",
      "Reach forge.example: Failed",
      "Sign in to Forge: Not checked",
      "Whaleshark server on Forge: Not checked",
      "The server is running: Not checked",
      "This app and the server work together: Not checked",
    ]);
    expect(
      dialog.getByText("Check that the computer is on, and that no firewall blocks SSH."),
    ).toBeTruthy();
    expect(machines.mocks.retry).not.toHaveBeenCalled();
    const write = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: write },
      configurable: true,
    });
    await user.click(dialog.getByRole("button", { name: "Copy log" }));
    expect(write.mock.calls[0]![0]).toContain("Reach forge.example: FAILED.");
    expect(write.mock.calls[0]![0]).not.toContain("Timed out");
  });

  test("Remove asks first: Cancel leaves the connection, a refusal says why, and a confirmed removal closes", async () => {
    const { user, machines } = await renderDesktop();
    await openPage(user);
    await chooseAction(user, "Forge", "Remove…");
    let dialog = within(await screen.findByRole("dialog", { name: "Remove Forge?" }));
    expect(
      dialog.getByText(
        "This ends the link and deletes the saved connection. Nothing changes on Forge.",
      ),
    ).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove Forge?" })).toBeNull());
    expect(machines.mocks.remove).not.toHaveBeenCalled();
    machines.mocks.remove.mockResolvedValueOnce({ ok: false, message: "No such connection." });
    await chooseAction(user, "Forge", "Remove…");
    dialog = within(await screen.findByRole("dialog", { name: "Remove Forge?" }));
    await user.click(dialog.getByRole("button", { name: "Remove" }));
    expect((await dialog.findByRole("alert")).textContent).toBe("No such connection.");
    await user.click(dialog.getByRole("button", { name: "Remove" }));
    expect(machines.mocks.remove.mock.calls).toEqual([[forgeId], [forgeId]]);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove Forge?" })).toBeNull());
  });
});

test("another computer than the one on the list is said in its row, without a way on", async () => {
  const message = "The key that this computer shows is not the one on your list for Kiln.";
  const state = sshState(forgeId, { state: "needs-person", reason: "not-listed", message });
  const { user } = await renderDesktop([localSummary(), sshSummary(forgeId, "Forge", state)]);
  const forge = row(await openPage(user), "Forge");
  expect(forge.getByRole("alert").textContent).toBe(message);
  expect(forge.queryByRole("button", { name: "Connect" })).toBeNull();
  expect(forge.queryByRole("button", { name: "Try again" })).toBeNull();
});

describe("SSH questions", () => {
  const id = "a".repeat(32);
  const base = { id, machine: forgeId, text: "<b>Untrusted</b>" };
  async function setup() {
    const fake = fakeServer(connectedState(1));
    const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge")]);
    let show!: (value: unknown) => void;
    const off = vi.fn();
    const prompts = {
      onPrompt: (listener: typeof show) => {
        show = listener;
        return off;
      },
      answer: vi.fn(),
      cancel: vi.fn(),
      openInBrowser: vi.fn(),
    };
    const app = renderApp({
      source: createServerSource(fake.server),
      desktop: { server: fake.server, machines: machines.part, ...readDesktop({ prompts }) },
    });
    await flush();
    return { ...app, ...prompts, off, show: (prompt: Prompt | null) => act(() => show(prompt)) };
  }

  test("the SSH prompt hides native contents until withdrawal", async () => {
    const app = await setup();
    const place = vi.fn();
    const off = placeNative(document.body, place);
    try {
      expect(place.mock.calls.at(-1)?.[0]).toBeTruthy();
      app.show({ ...base, kind: "password" });
      await screen.findByLabelText("Answer for Forge");
      await waitFor(() => expect(place).toHaveBeenLastCalledWith(null));
      app.show(null);
      await waitFor(() => expect(place.mock.calls.at(-1)?.[0]).toBeTruthy());
    } finally {
      off();
    }
  });

  test("Enter answers a password, a question and a passphrase, and clears the field", async () => {
    const app = await setup();
    for (const [index, kind] of (["password", "question", "passphrase"] as const).entries()) {
      const prompt = String(index).repeat(32);
      app.show({
        ...base,
        id: prompt,
        kind,
        text: kind === "passphrase" ? "Enter passphrase for key '/tmp/key': " : base.text,
      });
      const dialog = within(
        await screen.findByRole("dialog", { name: new RegExp(kind + " for Forge", "i") }),
      );
      if (kind === "passphrase") expect(dialog.getByText("Unlock the key /tmp/key.")).toBeTruthy();
      else expect(dialog.getByText(base.text)).toBeTruthy();
      const input = dialog.getByLabelText("Answer for Forge") as HTMLInputElement;
      expect(input.type).toBe("password");
      expect(input.autocomplete).toBe("off");
      expect(input.getAttribute("spellcheck")).toBe("false");
      await app.user.type(input, "code{Enter}");
      expect(input.value).toBe("");
      expect(app.answer).toHaveBeenLastCalledWith(forgeId, prompt, "code");
      app.show(null);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(app.answer).toHaveBeenCalledTimes(3);
  });

  test("Escape, Close, Cancel and withdrawal clear an unanswered input", async () => {
    const app = await setup();
    for (const [index, action] of ["Escape", "Close", "Cancel", "withdrawal"].entries()) {
      const prompt = String(index).repeat(32);
      app.show({ ...base, id: prompt, kind: "password" });
      const input = (await screen.findByLabelText("Answer for Forge")) as HTMLInputElement;
      await app.user.type(input, "temporary");
      app.cancel.mockClear();
      if (action === "Escape") await app.user.keyboard("{Escape}");
      else if (action === "withdrawal") app.show(null);
      else await app.user.click(screen.getByRole("button", { name: action }));
      expect(input.value).toBe("");
      if (action === "withdrawal") expect(app.cancel).not.toHaveBeenCalled();
      else expect(app.cancel).toHaveBeenCalledExactlyOnceWith(forgeId, prompt);
      app.show(null);
    }
    expect(app.answer).not.toHaveBeenCalled();
  });

  test("refuses a paste containing a line break or NUL before the input changes it", async () => {
    const app = await setup();
    app.show({ ...base, kind: "password" });
    const input = (await screen.findByLabelText("Answer for Forge")) as HTMLInputElement;
    for (const separator of ["\r\n", "\r", "\n", "\0"]) {
      await app.user.click(input);
      await app.user.paste("one" + separator + "two");
      await app.user.click(screen.getByRole("button", { name: "Continue" }));
      expect(app.answer).not.toHaveBeenCalled();
      expect(input.value).toBe("");
      expect(screen.getByRole("alert").textContent).toContain(
        "Enter the answer again on one line.",
      );
    }
    await app.user.type(input, "retry{Enter}");
    expect(app.answer).toHaveBeenCalledExactlyOnceWith(forgeId, id, "retry");
  });

  test("trust shows the whole text and a separate fingerprint over Settings", async () => {
    const app = await setup();
    await openPage(app.user);
    const fingerprint = "SHA256:" + "x".repeat(43);
    for (const [index, prefix] of ["is", "is:"].entries()) {
      const prompt = String(index).repeat(32);
      const text = `${base.text} ED25519 key fingerprint ${prefix} ${fingerprint}`;
      app.show({ ...base, id: prompt, kind: "host-key", text, fingerprint, keyType: "ED25519" });
      const dialog = within(
        await screen.findByRole("dialog", { name: "First connection to Forge" }),
      );
      expect(dialog.getByText(/remembers the computer from now on/)).toBeTruthy();
      const check = dialog.getByText("How to check").closest("details")!;
      expect(check.open).toBe(false);
      expect(within(check).getByText(text)).toBeTruthy();
      expect(within(check).getByText(fingerprint)).toBeTruthy();
      expect(within(check).getByText(/ssh-keygen/)).toBeTruthy();
      await app.user.click(dialog.getByRole("button", { name: "Trust and connect" }));
      expect(app.answer).toHaveBeenLastCalledWith(forgeId, prompt, "yes");
      app.show(null);
    }
    app.show({
      ...base,
      kind: "host-key",
      text: `${base.text} ED25519 key fingerprint is ${fingerprint}`,
      fingerprint: "SHA256:short",
      keyType: "ED25519",
    });
    expect(screen.queryByText("Trust and connect")).toBeNull();
  });

  test("Allow and Deny are buttons, not a typed answer, and information and browser sign-in have no answer field", async () => {
    const app = await setup();
    app.show({ ...base, kind: "confirm" });
    expect(await screen.findByRole("dialog", { name: "Confirm for Forge" })).toBeTruthy();
    expect(screen.queryByLabelText("Answer for Forge")).toBeNull();
    await app.user.click(screen.getByRole("button", { name: "Allow" }));
    expect(app.answer).toHaveBeenCalledExactlyOnceWith(forgeId, id, "");
    app.show(null);
    const second = "b".repeat(32);
    app.show({ ...base, id: second, kind: "confirm" });
    await app.user.click(await screen.findByRole("button", { name: "Deny" }));
    expect(app.cancel).toHaveBeenCalledExactlyOnceWith(forgeId, second);
    app.show(null);
    app.cancel.mockClear();
    app.show({ ...base, kind: "information" });
    const dialog = within(await screen.findByRole("dialog", { name: "Information for Forge" }));
    expect(dialog.queryByRole("button", { name: "Continue" })).toBeNull();
    await app.user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(app.cancel).toHaveBeenCalledExactlyOnceWith(forgeId, id);
    const address = "https://login.tailscale.com/a/example";
    app.show({ ...base, kind: "tailscale", id: "b".repeat(32), text: address, address });
    expect(
      await screen.findByRole("dialog", { name: "Tailscale asks you to sign in for Forge" }),
    ).toBeTruthy();
    expect(screen.getByText(address)).toBeTruthy();
    expect(screen.queryByRole("link", { name: address })).toBeNull();
    await app.user.click(screen.getByRole("button", { name: "Open in browser" }));
    expect(app.openInBrowser).toHaveBeenCalledExactlyOnceWith(forgeId, "b".repeat(32));
    expect(screen.getByText(address)).toBeTruthy();
  });
});

test("missing or malformed prompt methods and malformed questions do not reach the dialog", () => {
  let forward!: (value: unknown) => void;
  const off = vi.fn();
  const prompts = {
    onPrompt: (listener: typeof forward) => {
      forward = listener;
      return off;
    },
    answer: vi.fn(),
    cancel: vi.fn(),
    openInBrowser: vi.fn(),
  };
  for (const name of Object.keys(prompts))
    expect(readDesktop({ prompts: { ...prompts, [name]: null } }).prompts).toBeUndefined();
  const listener = vi.fn();
  const stop = readDesktop({ prompts }).prompts!.onPrompt(listener);
  const base = { id: "a".repeat(32), machine: forgeId, text: "question", kind: "question" };
  for (const invalid of [
    null,
    {},
    false,
    { id: "bad" },
    { machine: "local" },
    { text: "é".repeat(2049) },
    { kind: "bogus" },
    { kind: "host-key" },
    { kind: "tailscale", address: "https://example.test" },
  ]) {
    forward(
      invalid && typeof invalid === "object" && Object.keys(invalid).length
        ? { ...base, ...invalid }
        : invalid,
    );
    expect(listener).toHaveBeenLastCalledWith(null);
  }
  forward(base);
  expect(listener).toHaveBeenLastCalledWith(base);
  stop();
  expect(off).toHaveBeenCalledOnce();
});

describe("a client that keeps its own list of connections", () => {
  const heading = "Add a connection";
  const host = () => screen.getByRole("textbox", { name: "Host" });
  const button = (label: string) => screen.getByRole("button", { name: label });
  const appInfo = { version: "0.0.1+abc" };

  test("the first host survives a visit to Settings", async () => {
    const machines = fakeMachines([]);
    const desktop = readDesktop({
      platform: "windows",
      localServer: false,
      machines: machines.part,
    });
    const { user } = renderApp({ desktop, workspace: createWorkspace(desktop) });
    await user.type(await screen.findByRole("textbox", { name: "Host" }), "forge.test");
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("group", { name: "General" });
    await user.keyboard("{Escape}");
    expect(host()).toHaveProperty("value", "forge.test");
  });

  test("waits for the first list, keeps the store warning and lets the person add, cancel and reopen", async () => {
    const machines = fakeMachines([], { storeProblem: "The saved connections could not be read." });
    const pending = deferred<never[]>();
    machines.part.list = () => pending.promise;
    const desktop = readDesktop({
      platform: "windows",
      localServer: false,
      sshMultiplexing: false,
      app: appInfo,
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
      screen.getByText(
        "Whaleshark on Windows works with servers on your other computers over SSH.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("The saved connections could not be read.")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "How to connect a computer" }).getAttribute("href"),
    ).toBe(guideLink("docs/connect-a-computer.md"));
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
      machines.set([sshSummary(forgeId, "Forge", undefined, { route: 1 })]);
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

  test("About and Connections without a local server", async () => {
    const machines = fakeMachines([localSummary(undefined, { selection: 1 })]);
    const desktop = readDesktop({
      localServer: false,
      app: appInfo,
      server: { ...fakeServer().server, dropUpload: vi.fn() },
      machines: machines.part,
    });
    const workspace = createWorkspace(desktop);
    const { user } = renderApp({ desktop, workspace });
    await user.click(button("Settings"));
    const general = within(await screen.findByRole("group", { name: "General" }));
    await user.click(general.getByRole("button", { name: "About" }));
    const about = within(await screen.findByRole("group", { name: "About" }));
    const version = `Version ${appVersionLabel(appInfo.version)}`;
    expect(about.getByText(version)).toBeTruthy();
    await user.click(about.getByRole("button", { name: "Connections" }));
    const page = within(await screen.findByRole("group", { name: "Connections" }));
    expect(page.queryByText("This computer")).toBeNull();
    expect(page.queryByText(version)).toBeNull();
    expect(page.queryByText(/Pair Android/)).toBeNull();
    await user.click(page.getByRole("button", { name: "Add a connection…" }));
    expect(await screen.findByRole("dialog", { name: "Add a connection" })).toBeTruthy();
  });

  test("an unreadable list cannot switch the client to sample or local data", async () => {
    const machines = fakeMachines([]);
    const list = vi.fn(async () => {
      throw Error("failed");
    });
    const desktop = readDesktop({ localServer: false, machines: { ...machines.part, list } });
    const workspace = createWorkspace(desktop);
    const { user } = renderApp({ desktop, workspace });
    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
    await user.click(button("Settings"));
    await screen.findByRole("group", { name: "General" });
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
    expect(workspace.source.getConnection()).toMatchObject({ source: "server", state: noMachine });
    expect(workspace.source.getState()).toMatchObject({ machines: [], sessions: [], projects: [] });
  });

  test("Cancel gets focus and Escape closes the setup dialog", async () => {
    const user = userEvent.setup();
    const close = vi.fn(),
      choose = vi.fn();
    render(
      <SetupDialog
        name="Box"
        sshMultiplexing={false}
        action="install"
        local={false}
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
  });
});

describe("the connection form", () => {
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
    const page = within(await screen.findByRole("group", { name: "Connections" }));
    await user.click(page.getByRole("button", { name: "Add a connection…" }));
    return within(await screen.findByRole("dialog", { name: "Add a connection" }));
  }

  async function openEditDialog(user: User, name = "Forge") {
    const open = screen.queryByRole("group", { name: "Connections" });
    if (!open) await user.click(screen.getByRole("button", { name: /^Connections: / }));
    const page = within(await screen.findByRole("group", { name: "Connections" }));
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

  test("editing a connection starts from the saved fields, shows the Windows identity example and error, and saves them with the id", async () => {
    const { user, machines } = await renderDesktop(undefined, false);
    const dialog = await openEditDialog(user);
    expect(dialog.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect((dialog.getByRole("textbox", { name: "Host" }) as HTMLInputElement).value).toBe(
      "forge.example",
    );
    expect((dialog.getByRole("textbox", { name: "User" }) as HTMLInputElement).value).toBe("ada");
    expect((dialog.getByRole("textbox", { name: "Port" }) as HTMLInputElement).value).toBe("2222");
    const field = dialog.getByRole("textbox", { name: "Identity file" }) as HTMLInputElement;
    expect(field.value).toBe("~/.ssh/forge");
    expect(
      dialog
        .getByRole("switch", { name: "Connect when Whaleshark starts" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(field.getAttribute("placeholder")).toBe("C:\\Users\\me\\.ssh\\id_ed25519");
    await user.clear(field);
    await user.type(field, "/id");
    expect(describedBy(field)).toBe(messages.windowsIdentity);
    expect(saveButton(dialog).hasAttribute("disabled")).toBe(true);
    await user.clear(field);
    await user.type(field, "~\\keys\\id");
    expect(describedBy(field)).toBeUndefined();
    expect(saveButton(dialog).hasAttribute("disabled")).toBe(false);
    await user.clear(dialog.getByRole("textbox", { name: "Port" }));
    await user.click(saveButton(dialog));
    expect(machines.mocks.save).toHaveBeenCalledExactlyOnceWith({
      id: forgeId,
      host: "forge.example",
      user: "ada",
      identityFile: "~\\keys\\id",
      connectAtStart: false,
    });
  });

  describe("the connection dialog", () => {
    test("starts empty with placeholders and no error, shows an emptied host's error, saves a host alone, and saves every field with the port as a number and the switch as chosen", async () => {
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
      await user.paste("anvil.example");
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
      const page = within(screen.getByRole("group", { name: "Connections" }));
      await user.click(page.getByRole("button", { name: "Add a connection…" }));
      const next = within(await screen.findByRole("dialog", { name: "Add a connection" }));
      for (const [name, value] of [
        ["Host", "anvil.example"],
        ["User", "grace"],
        ["Port", "2200"],
        ["Identity file", "~/.ssh/anvil"],
      ]) {
        await user.click(next.getByRole("textbox", { name }));
        await user.paste(value);
      }
      await user.click(next.getByRole("switch", { name: "Connect when Whaleshark starts" }));
      await user.click(saveButton(next));
      expect(machines.mocks.save).toHaveBeenLastCalledWith({
        host: "anvil.example",
        user: "grace",
        port: 2200,
        identityFile: "~/.ssh/anvil",
        connectAtStart: false,
      });
    });

    test("shows one error under the field for each kind of bad value, and keeps Save off", async () => {
      const { user } = await renderDesktop();
      const dialog = await openAddDialog(user);
      const host = dialog.getByRole("textbox", { name: "Host" });
      await user.click(host);
      await user.paste("good.example");
      for (const [label, value, message] of [
        ["Host", "-oProxyCommand=x", messages.hostDash],
        ["User", "-ada", messages.user],
        ["Port", "70000", messages.port],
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
  });
});

describe("a machine's name and icon", () => {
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
    const page = within(await screen.findByRole("group", { name: "Connections" }));
    await user.click(page.getByRole("button", { name: `Actions for ${name}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Name and icon…" }));
    return within(await screen.findByRole("dialog", { name: `Name and icon of ${name}` }));
  }

  const updates = (fake: ReturnType<typeof fakeServer>) =>
    fake.requests.filter((request) => request.method === "settings.update").map((r) => r.params);

  const iconOf = (root: Element | null) =>
    root?.querySelector("svg:not(.lucide-chevron-right)")?.getAttribute("class");
  const rowIcon = async (name: string) => {
    act(() => openSettings("connections"));
    const page = within(await screen.findByRole("group", { name: "Connections" }));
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
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /^Name and icon/ })).toBeNull(),
    );
    for (const link of ["save", "connect", "disconnect", "retry"] as const)
      expect(machines.mocks[link]).not.toHaveBeenCalled();
    const local = await openIdentity(user, "studio");
    await user.type(local.getByRole("textbox", { name: "Name" }), "Desk{Enter}");
    expect(updates(a)).toEqual([{ displayName: "Desk" }]);
    expect(updates(b)).toEqual([]);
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

    test("and the name go back to the detected icon and the host name", async () => {
      const { user, b } = await start({
        name: "Build box",
        icons: { icon: "linux", detectedIcon: "cloud" },
      });
      const dialog = await openIdentity(user, "Build box");
      const field = dialog.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
      expect([field.value, field.placeholder]).toEqual(["Build box", "forge"]);
      expect(dialog.getByRole("radio", { name: "Linux" }).getAttribute("aria-checked")).toBe(
        "true",
      );
      await user.clear(field);
      await user.click(dialog.getByRole("radio", { name: "Automatic (Cloud)" }));
      await user.click(dialog.getByRole("button", { name: "Save" }));
      expect(updates(b)).toEqual([{ displayName: "", displayIcon: "" }]);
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
      return screen.findByRole("group", { name: name === "projects" ? "Folders" : "Connections" });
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
      const scope = () =>
        within(projects).getByRole("combobox", { name: "Applies to" }).textContent;
      await waitFor(() => expect(scope()).toBe("This computer"));
      expect(projects.textContent).toContain("reef · On this computer");
      expect(within(projects).getByRole("button", { name: "Add folder…" })).toBeTruthy();
      act(() => machines.set([{ ...local, name: "desk" }, forge]));
      await waitFor(() => expect(projects.textContent).toContain("reef · On desk"));
      expect(scope()).toBe("desk");
      expect(projects.textContent).not.toContain("this computer");
      const connections = within(await page("connections"));
      expect(connections.getByRole("group", { name: "desk" }).textContent).toContain(
        "This computer",
      );
      expect(connections.getByRole("group", { name: "Forge" }).textContent).not.toContain(
        "This computer",
      );
    });
  });
});

test.each([1, 4])("Remove warns about %i unsent messages on this computer", async (count) => {
  const { user, machines } = await renderDesktop();
  await openPage(user);
  draftFor("", forgeId).update({ text: "start" });
  draftFor("", anvilId).update({ text: "elsewhere" });
  if (count === 4) {
    const reply = draftFor("s", forgeId);
    reply.update({ text: "later" });
    reply.exchange();
    reply.update({ text: "reply" });
    closeMachineDrafts(forgeId);
    writeUnsent({ machine: forgeId, session: "s" }, [
      {
        key: crypto.randomUUID(),
        at: Date.now(),
        text: "waiting",
        delivery: "queue",
        files: [],
        excerpts: [],
        state: "waiting",
      },
    ]);
  }
  await chooseAction(user, "Forge", "Remove…");
  const dialog = await screen.findByRole("dialog", { name: "Remove Forge?" });
  expect(dialog.textContent).toContain(
    `This deletes ${count} unsent message${count === 1 ? "" : "s"} on this device.`,
  );
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect(machines.mocks.remove).toHaveBeenCalledWith(forgeId);
});

test("Remove counts written answers once per waiting request", async () => {
  const { user, source } = await renderDesktop();
  await openPage(user);
  const remote = createServerSource(fakeServer(forgeConnected).server);
  source.forMachine = (id) => (id === forgeId ? remote : source);
  await flush();
  const answer = (id: string) => answeringOf(remote, id, id, { id, seq: 1 });
  answer("approval").insteadField().update({ text: "Do this instead" });
  const question = {
    text: "Which?",
    header: null,
    multiple: false,
    options: [],
    written: true,
  } as const;
  for (const field of answer("questions").fieldsFor([question, question]))
    field.update({ text: "written" });
  answer("sent").insteadField().update({ text: "already taken" });
  answer("sent").update({ wordsTaken: true });
  await chooseAction(user, "Forge", "Remove…");
  expect((await screen.findByRole("dialog", { name: "Remove Forge?" })).textContent).toContain(
    "2 unsent messages",
  );
});
