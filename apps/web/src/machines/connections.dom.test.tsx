import { placeNative } from "../shell/place-native";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { readDesktop, type Prompt } from "../desktop/desktop";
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

describe("the Connections page with machines", () => {
  test("says Connections once, and keeps the way to add one above the list", async () => {
    const { user } = await renderDesktop();
    const page = await openPage(user);
    expect(page.getAllByRole("heading", { name: "Connections" })).toHaveLength(1);
    const list = within(page.getByRole("region", { name: "Connections" }));
    expect(list.getByRole("button", { name: "Add a connection…" })).toBeTruthy();
    expect(list.getByRole("group", { name: "Forge" })).toBeTruthy();
  });

  test("has a row for this computer and each connection, in order, each a group named for its machine", async () => {
    const { user } = await renderDesktop([
      localSummary(),
      sshSummary(forgeId, "Forge", forgeConnected),
      sshSummary(anvilId, "Anvil", undefined, { active: false }),
    ]);
    const page = await openPage(user);
    expect(
      page
        .getAllByRole("group")
        .map((group) => group.getAttribute("aria-label"))
        .filter((name) => name !== null),
    ).toEqual(["This computer", "Forge", "Anvil"]);
    expect(page.getByRole("button", { name: "Add a connection…" })).toBeTruthy();
  });

  test("shows a connection's state in words, its versions and how it connects", async () => {
    const { user, machines } = await renderDesktop();
    const page = await openPage(user);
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
    expect(local.queryByText("Host name")).toBeNull();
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

  test.each(tryAgainStates)(
    "Retry the right machine when the state is %s",
    async (_name, state) => {
      const { user, machines } = await renderDesktop([
        localSummary(),
        sshSummary(forgeId, "Forge", state),
      ]);
      const forge = row(await openPage(user), "Forge");
      await user.click(
        forge.getByRole("button", {
          name: state.state === "needs-person" ? "Connect" : "Try again",
        }),
      );
      expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forgeId);
    },
  );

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

  test("this computer has Try again unless it is connected, and only a name and icon to change", async () => {
    const { user, machines, fake } = await renderDesktop([
      localSummary(sshState("local", { state: "not-running", connectedBefore: false })),
      sshSummary(forgeId, "Forge", forgeConnected),
    ]);
    act(() => fake.setState(forgeConnected));
    const local = row(await openPage(user), "This computer");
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

  test("Remove asks first, and Cancel leaves the connection", async () => {
    const { user, machines } = await renderDesktop();
    await openPage(user);
    await chooseAction(user, "Forge", "Remove…");
    const dialog = within(await screen.findByRole("dialog", { name: "Remove Forge?" }));
    expect(
      dialog.getByText(
        "This ends the link and deletes the saved connection. Nothing changes on Forge.",
      ),
    ).toBeTruthy();
    expect(machines.mocks.remove).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove Forge?" })).toBeNull());
    expect(machines.mocks.remove).not.toHaveBeenCalled();
  });

  test("Remove, once confirmed, removes the connection and closes", async () => {
    const { user, machines } = await renderDesktop();
    await openPage(user);
    await chooseAction(user, "Forge", "Remove…");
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
    await openPage(user);
    await chooseAction(user, "Forge", "Remove…");
    const dialog = within(await screen.findByRole("dialog", { name: "Remove Forge?" }));
    await user.click(dialog.getByRole("button", { name: "Remove" }));
    expect((await dialog.findByRole("alert")).textContent).toBe("No such connection.");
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

  test.each(["password", "question", "passphrase"] as const)(
    "Enter answers a %s and clears the field",
    async (kind) => {
      const app = await setup();
      app.show({
        ...base,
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
      expect(app.answer).toHaveBeenCalledExactlyOnceWith(forgeId, id, "code");
      app.show(null);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  test.each(["Escape", "Close", "Cancel", "withdrawal"])(
    "%s clears an unanswered input",
    async (action) => {
      const app = await setup();
      app.show({ ...base, kind: "password" });
      const input = (await screen.findByLabelText("Answer for Forge")) as HTMLInputElement;
      await app.user.type(input, "temporary");
      if (action === "Escape") await app.user.keyboard("{Escape}");
      else if (action === "withdrawal") app.show(null);
      else await app.user.click(screen.getByRole("button", { name: action }));
      expect(input.value).toBe("");
      if (action === "withdrawal") expect(app.cancel).not.toHaveBeenCalled();
      else expect(app.cancel).toHaveBeenCalledExactlyOnceWith(forgeId, id);
      expect(app.answer).not.toHaveBeenCalled();
    },
  );

  test.each(["\r\n", "\r", "\n", "\0"])(
    "refuses a paste containing %j before the input changes it",
    async (separator) => {
      const app = await setup();
      app.show({ ...base, kind: "password" });
      const input = (await screen.findByLabelText("Answer for Forge")) as HTMLInputElement;
      await app.user.click(input);
      await app.user.paste("one" + separator + "two");
      await app.user.click(screen.getByRole("button", { name: "Continue" }));
      expect(app.answer.mock.calls.length).toBe(0);
      expect(input.value).toBe("");
      expect(screen.getByRole("alert")).toBeTruthy();
      await app.user.type(input, "retry{Enter}");
      expect(app.answer).toHaveBeenCalledExactlyOnceWith(forgeId, id, "retry");
    },
  );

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

  test.each(["is", "is:"])(
    "trust shows the whole text and a separate fingerprint after “%s” over Settings",
    async (prefix) => {
      const app = await setup();
      await openPage(app.user);
      const fingerprint = "SHA256:" + "x".repeat(43);
      const text = `${base.text} ED25519 key fingerprint ${prefix} ${fingerprint}`;
      app.show({ ...base, kind: "host-key", text, fingerprint, keyType: "ED25519" });
      const dialog = within(await screen.findByRole("dialog", { name: "New host key for Forge" }));
      expect(dialog.getByText(text)).toBeTruthy();
      expect(dialog.getByText(fingerprint)).toBeTruthy();
      expect(dialog.getByText(/Check that this fingerprint/)).toBeTruthy();
      await app.user.click(dialog.getByRole("button", { name: "Trust and connect" }));
      expect(app.answer).toHaveBeenCalledExactlyOnceWith(forgeId, id, "yes");
      app.show({
        ...base,
        kind: "host-key",
        text,
        fingerprint: "SHA256:short",
        keyType: "ED25519",
      });
      expect(screen.queryByText("Trust and connect")).toBeNull();
    },
  );

  test.each(["Allow", "Deny"])("%s is a button, not a typed answer", async (action) => {
    const app = await setup();
    app.show({ ...base, kind: "confirm" });
    expect(await screen.findByRole("dialog", { name: "Confirm for Forge" })).toBeTruthy();
    expect(screen.queryByLabelText("Answer for Forge")).toBeNull();
    await app.user.click(screen.getByRole("button", { name: action }));
    if (action === "Allow") expect(app.answer).toHaveBeenCalledExactlyOnceWith(forgeId, id, "");
    else expect(app.cancel).toHaveBeenCalledExactlyOnceWith(forgeId, id);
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
