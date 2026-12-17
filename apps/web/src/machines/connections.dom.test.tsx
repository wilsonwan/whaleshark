import { placeNative } from "../shell/place-native";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { readDesktop, type Prompt } from "../desktop/desktop";
import { noMachine } from "../desktop/server";
import { deferred } from "../test/agents";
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
import { SetupDialog } from "./SetupDialog";
import { createWorkspace } from "./workspace";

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
  const page = within(await screen.findByRole("dialog", { name: "Connections" }));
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

describe("the Connections page with machines", () => {
  test("lists this computer and each connection in order, with its state, versions and how it connects", async () => {
    const { user, machines } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", forgeConnected),
      sshSummary(anvilId, "Anvil", undefined, { active: false }),
    ]);
    const page = await openPage(user);
    expect(page.getAllByRole("heading", { name: "Connections" })).toHaveLength(1);
    const list = within(page.getByRole("region", { name: "Connections" }));
    expect(list.getByRole("button", { name: "Add a connection…" })).toBeTruthy();
    expect(
      page
        .getAllByRole("group")
        .map((group) => group.getAttribute("aria-label"))
        .filter((name) => name !== null),
    ).toEqual(["This computer", "Forge", "Anvil"]);
    expect(page.queryByRole("status")).toBeNull();
    const forge = row(page, "Forge");
    expect(forge.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "Connects as",
      "Server version",
      "Server protocol",
    ]);
    expect(forge.getByText("Connected")).toBeTruthy();
    expect(forge.getByText("ada@forge.example.com:22")).toBeTruthy();
    expect(forge.getByText("0.7.0")).toBeTruthy();
    expect(machines.mocks.describe).toHaveBeenCalledWith(forgeId);
    expect(forge.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(forge.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(forge.getByRole("button", { name: "Disconnect" }));
    expect(machines.mocks.disconnect).toHaveBeenCalledExactlyOnceWith(forgeId);
  });

  test("says why `ssh -G` could not say how it connects, and that the store could not be read", async () => {
    const { user } = await renderDesktop(undefined, {
      view: { error: "ssh -G failed" },
      storeProblem: "The saved connections could not be read.",
    });
    const page = await openPage(user);
    expect(row(page, "Forge").getByText("ssh -G failed")).toBeTruthy();
    expect(page.getByText("The saved connections could not be read.")).toBeTruthy();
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
    expect(forge.queryByText("Cannot reach the server")).toBeNull();
    expect(forge.queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(forge.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(forge.getByRole("button", { name: "Connect" }));
    expect(machines.mocks.connect).toHaveBeenCalledExactlyOnceWith(forgeId);
  });

  test("Try again, or Connect when a person is needed, retries the right machine", async () => {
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
    ]);
    const page = await openPage(user);
    const forge = row(page, "Forge");
    expect(forge.getByText("Sign-in needed")).toBeTruthy();
    expect(forge.getByText("ada@forge: Permission denied (publickey).")).toBeTruthy();
    await user.click(forge.getByRole("button", { name: "Connect" }));
    await user.click(row(page, "Anvil").getByRole("button", { name: "Try again" }));
    await user.click(row(page, "Kiln").getByRole("button", { name: "Try again" }));
    expect(machines.mocks.retry.mock.calls).toEqual([[forgeId], [anvilId], [kilnId]]);
  });

  test("no Try again while connecting, when the server is not running or is incompatible", async () => {
    const { user } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", sshState(forgeId, { state: "connecting" })),
      sshSummary(
        anvilId,
        "Anvil",
        sshState(anvilId, { state: "not-running", connectedBefore: false }),
      ),
      sshSummary(
        kilnId,
        "Kiln",
        sshState(kilnId, {
          state: "incompatible",
          server: { name: "whaleshark-server", version: "3.0.0" },
          serverProtocol: 2,
          appProtocol: 1,
        }),
      ),
    ]);
    const page = await openPage(user);
    for (const name of ["Forge", "Anvil", "Kiln"]) {
      expect(row(page, name).queryByRole("button", { name: "Try again" })).toBeNull();
      expect(row(page, name).getByRole("button", { name: "Disconnect" })).toBeTruthy();
    }
  });

  test("this computer shows its own state, has Try again unless it is connected, and only a name and icon to change", async () => {
    const { user, machines, fake } = await renderDesktop([
      localSummary(sshState("local", { state: "not-running", connectedBefore: false })),
      sshSummary(forgeId, "Forge", forgeConnected),
    ]);
    act(() => fake.setState(forgeConnected));
    const page = await openPage(user);
    const local = row(page, "This computer");
    expect(row(page, "Forge").getByText("0.7.0")).toBeTruthy();
    expect(local.queryByText("Host name")).toBeNull();
    expect(local.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(local.queryByRole("button", { name: "Disconnect" })).toBeNull();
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
      expect(screen.getByRole("alert")).toBeTruthy();
    }
    await app.user.type(input, "retry{Enter}");
    expect(app.answer).toHaveBeenCalledExactlyOnceWith(forgeId, id, "retry");
  });

  test("Continue refuses oversized answers without clipping", async () => {
    const app = await setup();
    app.show({ ...base, kind: "question" });
    const input = (await screen.findByLabelText("Answer for Forge")) as HTMLInputElement;
    for (const value of ["é".repeat(511) + "x", "\0", "\u0001".repeat(681)]) {
      fireEvent.input(input, { target: { value } });
      await app.user.click(screen.getByRole("button", { name: "Continue" }));
      expect(input.value).toBe("");
      expect(app.answer).not.toHaveBeenCalled();
      expect(screen.getByRole("alert")).toBeTruthy();
    }
    fireEvent.input(input, { target: { value: "é".repeat(511) } });
    await app.user.click(screen.getByRole("button", { name: "Continue" }));
    expect(app.answer).toHaveBeenCalledExactlyOnceWith(forgeId, id, "é".repeat(511));
  });

  test("trust shows the whole text and a separate fingerprint over Settings", async () => {
    const app = await setup();
    await openPage(app.user);
    const fingerprint = "SHA256:" + "x".repeat(43);
    for (const [index, prefix] of ["is", "is:"].entries()) {
      const prompt = String(index).repeat(32);
      const text = `${base.text} ED25519 key fingerprint ${prefix} ${fingerprint}`;
      app.show({ ...base, id: prompt, kind: "host-key", text, fingerprint, keyType: "ED25519" });
      const dialog = within(await screen.findByRole("dialog", { name: "New host key for Forge" }));
      expect(dialog.getByText(text)).toBeTruthy();
      expect(dialog.getByText(fingerprint)).toBeTruthy();
      expect(dialog.getByText(/Check that this fingerprint/)).toBeTruthy();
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

  test("Allow and Deny are buttons, not a typed answer", async () => {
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
  });

  test("information and browser sign-in have no answer field", async () => {
    const app = await setup();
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
      app: appInfo,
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
    expect(about.getByText(appInfo.version + " (development build)")).toBeTruthy();
    await user.click(about.getByRole("button", { name: "Connections" }));
    const page = within(await screen.findByRole("dialog", { name: "Connections" }));
    expect(!!page.queryByText("This computer")).toBe(localServer);
    expect(!!page.queryByText("App version")).toBe(localServer);
    expect(!!page.queryByText(appInfo.version + " (development build)")).toBe(localServer);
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
});
