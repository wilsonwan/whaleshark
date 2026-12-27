import { writeSavedSetting } from "../saved-settings";
import { act, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { readState, type MachineState, type ServerState } from "../desktop/server";
import type { MachineSummary } from "../machines/interface";
import type { ConnectionStatus } from "../sessions";
import { createMockSource } from "../sessions/mock";
import { createServerSource } from "../sessions/server-source";
import { openSettings, renderApp } from "../test/app";
import { renderNotice } from "../test/connection-notice";
import {
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
  unfoldComputer,
} from "../test/machines";
import { connectedState, fakeServer, machine, onLocal, socket } from "../test/server";
import { stateSummary } from "./status";
import { project, session } from "../test/sessions";

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function renderOnServer(
  state: ServerState,
  draw: typeof renderApp | typeof renderNotice = renderApp,
) {
  const fake = fakeServer(state);
  const source = createServerSource(fake.server);
  const rendered = draw({ source });
  await flush();
  return { ...rendered, fake };
}

const noticeOnServer = (state: ServerState) => renderOnServer(state, renderNotice);
const notice = () => screen.getByRole("region", { name: "Connection" });
const noNotice = () => expect(screen.queryByRole("region", { name: "Connection" })).toBeNull();

function connectionButton() {
  return screen.getByRole("button", { name: /^Connections: / });
}

const connectionText = () =>
  connectionButton().getAttribute("aria-label")!.replace("Connections: ", "");

function listArea() {
  return screen.getByRole("complementary", { name: "Sidebar" });
}

const notRunning = (connectedBefore: boolean): ServerState => ({
  state: "not-running",
  connectedBefore,
  ...onLocal,
});
const unavailable = (connectedBefore: boolean): ServerState => ({
  state: "unavailable",
  message: "Permission denied: this user cannot open ~/.whaleshark/server.sock (EACCES)",
  connectedBefore,
  ...onLocal,
});
const incompatible = (serverProtocol: number, appProtocol: number): ServerState => ({
  state: "incompatible",
  server: { name: "whaleshark-server", version: "3.1.0" },
  serverProtocol,
  appProtocol,
  ...onLocal,
});

describe("the Connections button", () => {
  test("says Sample data in a plain browser, and the sample set is shown", async () => {
    const source = createMockSource({
      projects: [project("p")],
      sessions: [session("1", { title: "A sample session" })],
    });
    const { user } = renderApp({ source });
    expect(connectionText()).toBe("Sample data");
    expect(screen.getByText("A sample session")).toBeTruthy();
    await user.click(connectionButton());
    const page = within(await screen.findByRole("group", { name: "Connections" }));
    expect(
      page.getByText("This window shows sample data. It is not connected to a server."),
    ).toBeTruthy();
    for (const text of ["App version", "Install the server"])
      expect(page.queryByText(text)).toBeNull();
    expect(screen.queryByRole("note", { name: /Instance/ })).toBeNull();
  });

  test("names each server state in words", async () => {
    const states: [ServerState, string][] = [
      [{ state: "connecting", ...onLocal }, "Connecting"],
      [notRunning(false), "The server is not running"],
      [unavailable(false), "Cannot be reached"],
      [incompatible(2, 1), "This app needs an update"],
    ];
    for (const [state, text] of states) {
      const { unmount } = await renderOnServer(state);
      expect(connectionText()).toBe(text);
      unmount();
    }
  });

  test("says the server needs an update when it does not know the directory", async () => {
    const { fake } = await renderOnServer(connectedState(1, "0.0.1"));
    await act(async () => {
      fake.replyTo("directory.subscribe", {
        outcome: "error",
        code: "unknown_method",
        message: "No such method",
      });
    });
    await flush();
    expect(connectionText()).toBe("The server needs an update");
  });
});

describe("the connection notice", () => {
  test("says the server is too old when it does not know the directory", async () => {
    const { fake } = await noticeOnServer(connectedState(1, "0.0.1"));
    noNotice();
    await act(async () => {
      fake.replyTo("directory.subscribe", {
        outcome: "error",
        code: "unknown_method",
        message: "No such method",
      });
    });
    const area = within(notice());
    expect(area.getByText("The server on this computer needs an update.")).toBeTruthy();
    expect(area.getByText("Server version 0.0.1")).toBeTruthy();
  });

  test("shows nothing while the first attempt runs, then that no server is running, with Try again", async () => {
    const { fake, user } = await noticeOnServer({ state: "connecting", ...onLocal });
    noNotice();
    act(() => fake.setState(notRunning(false)));
    const area = within(notice());
    expect(area.getByText("The server on this computer is not running.")).toBeTruthy();
    expect(area.getByText(/A server that is updating its database also refuses/)).toBeTruthy();
    await user.click(area.getByRole("button", { name: "Try again" }));
    expect(fake.retry).toHaveBeenCalledOnce();
  });

  test("tells which side to update when the protocols differ", async () => {
    for (const [serverProtocol, appProtocol, advice] of [
      [1, 2, "The server on this computer needs an update."],
      [2, 1, "This app is too old for the server on this computer."],
    ] as const) {
      const { fake, user, unmount } = await noticeOnServer(
        incompatible(serverProtocol, appProtocol),
      );
      const area = within(notice());
      expect(area.getByText(advice)).toBeTruthy();
      expect(area.getByText("Server version 3.1.0.")).toBeTruthy();
      expect(area.queryByText(/protocol/)).toBeNull();
      await user.click(area.getByRole("button", { name: "Try again" }));
      expect(fake.retry).toHaveBeenCalledOnce();
      unmount();
    }
  });
});

describe("the sidebar and Projects page", () => {
  test("an empty directory has an empty list of folders, also after the connection is lost", async () => {
    const { fake, user } = await renderOnServer(connectedState(1));
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [machine("forge", 1)] });
    });
    await flush();
    act(() => fake.setState(notRunning(true)));
    expect(connectionText()).toBe("Reconnecting");
    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("open folders{Enter}");
    const page = await screen.findByRole("group", { name: "Folders" });
    expect(within(page).getByText("No folders")).toBeTruthy();
  });

  test("data held from before a lost connection stays shown", () => {
    const mock = createMockSource({
      projects: [project("p")],
      sessions: [session("1", { title: "Held session" })],
    });
    const lost: ConnectionStatus = {
      source: "server",
      state: notRunning(true),
      machine: "forge",
      live: false,
      tooOld: false,
    };
    renderApp({ source: { ...mock, getConnection: () => lost } });
    expect(within(listArea()).getByText("Held session")).toBeTruthy();
    expect(connectionText()).toBe("Reconnecting");
  });
});

describe("the Connections page", () => {
  async function openPage(user: ReturnType<typeof renderApp>["user"]) {
    await user.click(connectionButton());
    return within(await screen.findByRole("group", { name: "Connections" }));
  }

  test("in the desktop app, shows this computer with its state, name and version", async () => {
    const { fake, user } = await renderOnServer(connectedState(1, "0.4.0"));
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [machine("forge", 1)] });
    });
    await flush();
    expect(connectionText()).toBe("Connected to forge");
    expect(connectionButton().dataset.connectionTone).toBe("connected");
    act(() => fake.changed(1, "e", 1, 2, [machine("anvil", 2)]));
    expect(connectionText()).toBe("Connected to anvil");
    act(() => fake.changed(1, "e", 2, 3, [machine("forge", 3)]));
    await openPage(user);
    const row = unfoldComputer("forge");
    expect(row.getByText("Connected")).toBeTruthy();
    expect(row.getByText("0.4.0")).toBeTruthy();
    const terms = row.getAllByRole("term").map((term) => term.textContent);
    expect(terms).toEqual(["Server version", "Settings"]);
    expect(row.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("says when the computer may go to sleep under a working agent", async () => {
    const { fake, user } = await renderOnServer(connectedState(1));
    const forge = machine("forge", 1);
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [forge] });
    });
    await flush();
    const page = await openPage(user);
    const row = within(page.getByRole("group", { name: "forge" }));
    expect(row.queryByText(/may go to sleep/)).toBeNull();
    let seq = 1;
    const change = (awakeProblem?: string) => {
      const data = { name: "forge", awakeProblem };
      const entity = { kind: "machine", id: "machine-1", seq: seq + 1, data } as const;
      act(() => fake.changed(1, "e", seq, ++seq, [entity]));
    };
    change("unavailable");
    expect(row.getByText(/does not let the server keep it awake/)).toBeTruthy();
    change("sign-in-screen");
    expect(row.getByText(/sign-in screen has its own power settings/)).toBeTruthy();
    change("later");
    expect(row.getByText("The computer may go to sleep while an agent works.")).toBeTruthy();
    change();
    expect(row.queryByText(/may go to sleep/)).toBeNull();
  });

  test("when the server cannot be reached, shows the message and Try again", async () => {
    const { fake, user } = await renderOnServer(unavailable(false));
    expect(
      within(notice()).getByText("The server on this computer cannot be reached."),
    ).toBeTruthy();
    const page = await openPage(user);
    const row = within(page.getByRole("group", { name: "This computer" }));
    expect(row.getByText("Cannot be reached")).toBeTruthy();
    expect(row.getByText(/Permission denied/)).toBeTruthy();
    expect(row.queryByText("Server version")).toBeNull();
    await user.click(row.getByRole("button", { name: "Try again" }));
    expect(fake.retry).toHaveBeenCalledOnce();
  });

  test("when incompatible, shows the server's version", async () => {
    const { user } = await renderOnServer(incompatible(2, 1));
    await openPage(user);
    const row = unfoldComputer("This computer");
    expect(row.getByText("This app needs an update")).toBeTruthy();
    expect(row.getByText("3.1.0")).toBeTruthy();
    expect(row.queryByText(/protocol/)).toBeNull();
    expect(row.getByText(socket)).toBeTruthy();
  });
});

describe("a machine reached over SSH", () => {
  const forge = "0123456789ab";

  async function renderOnMachine(
    state: ServerState,
    draw: typeof renderApp | typeof renderNotice = renderNotice,
  ) {
    const fake = fakeServer(state);
    const machines = fakeMachines([localSummary(), sshSummary(forge, "Forge", state)]);
    const source = createServerSource(fake.server);
    const rendered = draw({
      source,
      desktop: { server: fake.server, machines: machines.part },
    });
    await flush();
    return { ...rendered, fake, machines };
  }

  const fingerprint = "SHA256:" + "A".repeat(43);
  const changed = [
    "The host key of forge.example has changed. Someone may be intercepting the connection, or the computer was reinstalled. Whaleshark will not connect to it.",
    fingerprint,
    "If you know why it changed, check the host and port and remove the old key from your known_hosts file in a terminal, then try again.",
  ].join("\n");
  const needsPerson = (reason: "auth" | "host-key-unknown" | "host-key-changed") =>
    sshState(forge, {
      state: "needs-person",
      reason,
      message:
        reason === "host-key-changed"
          ? changed
          : "ada@forge: Permission denied (publickey).\nTry another key.",
    });

  test("Connect from dictation opens the computer that needs sign-in", async () => {
    const { user } = await renderOnMachine(needsPerson("auth"), renderApp);
    writeSavedSetting("dictation.with", "model");
    writeSavedSetting("dictation.modelComputer", forge);
    act(() => openSettings("dictation"));
    const page = within(await screen.findByRole("group", { name: "Dictation" }));
    await user.click(page.getByRole("button", { name: "Connect" }));
    const row = await screen.findByRole("group", { name: "Forge" });
    expect(row.querySelector('[aria-expanded="true"]')).toBeTruthy();
    expect(row.contains(document.activeElement)).toBe(true);
    await user.click(row.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!);
    expect(row.querySelector('[aria-expanded="true"]')).toBeNull();
    act(() => openSettings("connections", forge));
    expect(row.querySelector('[aria-expanded="true"]')).toBeTruthy();
  });

  test("the button names what the machine needs", async () => {
    const states: [ServerState, string][] = [
      [needsPerson("auth"), "Needs you to sign in"],
      [needsPerson("host-key-changed"), "The host key changed"],
      [sshState(forge, { state: "not-installed", reason: "old" }), "The server needs an update"],
    ];
    for (const [state, text] of states) {
      const { unmount } = await renderOnMachine(state, renderApp);
      expect(connectionText()).toBe(text);
      expect(connectionButton().dataset.connectionTone).toBe("needs");
      unmount();
    }
  });

  test("the notice for a sign-in has one sentence and the button, and not what ssh printed", async () => {
    const { machines, user } = await renderOnMachine(needsPerson("auth"));
    const area = within(notice());
    expect(area.getByText("Forge needs you to sign in.")).toBeTruthy();
    expect(area.queryByText(/Permission denied/)).toBeNull();
    await user.click(area.getByRole("button", { name: "Sign in" }));
    expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forge);
  });

  test("the notice for a changed host key warns, and has nothing that accepts the key", async () => {
    const { machines, user } = await renderOnMachine(needsPerson("host-key-changed"));
    const area = within(notice());
    expect(area.getByText("The host key of Forge changed.")).toBeTruthy();
    expect(area.getByText(/SHA256:/).textContent).toBe(changed);
    expect(area.queryByRole("button", { name: /trust|accept|replace|remove|copy/i })).toBeNull();
    await user.click(area.getByRole("button", { name: "Try again" }));
    expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forge);
  });

  test("the notice for a server that is missing", async () => {
    const { machines, user } = await renderOnMachine(
      sshState(forge, { state: "not-installed", reason: "missing" }),
    );
    const area = within(notice());
    expect(area.getByText("Whaleshark is not installed on Forge.")).toBeTruthy();
    expect(
      area.getByText("Install the server there. This app checks again every 5 minutes."),
    ).toBeTruthy();
    await user.click(area.getByRole("button", { name: "Try again" }));
    expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forge);
  });

  test("a server missing on this computer is not said to be in Linux where the computer is Linux", async () => {
    const fake = fakeServer({ state: "not-installed", reason: "missing", ...onLocal });
    renderNotice({
      source: createServerSource(fake.server),
      desktop: { platform: "linux", server: fake.server },
    });
    await flush();
    expect(within(notice()).getByText(/^It runs your agents on this computer\./)).toBeTruthy();
  });

  test("the notice for a machine that cannot be reached names it and keeps the lines of the message", async () => {
    await renderOnMachine(
      sshState(forge, {
        state: "unavailable",
        message: "Cannot find forge.ts.net\nForge is a Tailscale address.",
        connectedBefore: false,
      }),
    );
    const area = within(notice());
    expect(area.getByText("Forge cannot be reached.")).toBeTruthy();
    expect(area.getByText(/Cannot find forge\.ts\.net/).textContent).toBe(
      "Cannot find forge.ts.net\nForge is a Tailscale address.",
    );
  });

  test("a server that was just installed is starting, without an error or a retry", async () => {
    const state = sshState(forge, { state: "connecting", starting: true });
    const fake = fakeServer(state);
    renderNotice({ source: createServerSource(fake.server), desktop: { server: fake.server } });
    await flush();
    const area = within(notice());
    expect(area.getByText(`The server on ssh://${forge} is starting.`)).toBeTruthy();
    expect(area.queryByRole("button")).toBeNull();
    expect(stateSummary(state)).toEqual({ text: "The server is starting", tone: "trying" });
  });

  test("a machine the list does not have is named by its address", async () => {
    const fake = fakeServer(sshState(forge, { state: "not-running", connectedBefore: false }));
    renderNotice({ source: createServerSource(fake.server), desktop: { server: fake.server } });
    await flush();
    expect(within(notice()).getByText(`The server on ssh://${forge} is not running.`)).toBeTruthy();
  });
});

describe("a server newer than this app", () => {
  const app = { version: "2.0.1" };
  const sentence =
    "The server (2.1.0) is newer than this app (2.0.1), so some things may be missing. Update this app.";

  function dropped(connection: number, version = "2.1.0"): MachineState {
    return { ...connectedState(connection, version), dropped: true } as MachineState;
  }

  function start(list: MachineSummary[]) {
    const machines = fakeMachines(list);
    const fake = fakeServer(list[0]!.state);
    const { user } = renderApp({
      desktop: { app, server: fake.server, machines: machines.part },
      source: createServerSource(fake.server),
    });
    return { user, machines };
  }

  const connections = () => screen.getByRole("button", { name: /^Connections:/, hidden: true });
  const isMarked = () =>
    connections().getAttribute("aria-label")!.includes("is newer than this app") &&
    connections().querySelector("[data-dot]")!.classList.contains("bg-working");
  const openPage = () => act(() => openSettings("connections"));

  test("the computer's row says it, the button for computers is marked, and a dismissed one comes back only on the next connection that drops something", async () => {
    const { user, machines } = start([localSummary(connectedState(1, "2.1.0"))]);
    await act(async () => machines.set([localSummary(connectedState(1, "2.1.0"))]));
    expect(isMarked()).toBe(false);
    await act(async () => machines.set([localSummary(dropped(1))]));
    expect(isMarked()).toBe(true);
    expect(screen.queryByText(sentence)).toBeNull();
    openPage();
    expect(await screen.findAllByText(sentence)).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    const isGone = () => screen.queryByText(sentence) === null && !isMarked();
    expect(isGone()).toBe(true);
    await act(async () => machines.set([localSummary(dropped(1))]));
    expect(isGone()).toBe(true);
    await act(async () => machines.set([localSummary(connectedState(2, "2.1.0"))]));
    expect(isGone()).toBe(true);
    await act(async () => machines.set([localSummary(dropped(2))]));
    expect(screen.getAllByText(sentence)).toHaveLength(1);
    expect(isMarked()).toBe(true);
  });

  test.each(["1.9.0", "2.0.1"])("a server %s is not called newer", async (version) => {
    const { machines } = start([localSummary()]);
    await act(async () => machines.set([localSummary(dropped(1, version))]));
    openPage();
    await screen.findByRole("group", { name: "This computer" });
    expect(screen.queryByText(/is newer than this app/)).toBeNull();
    expect(isMarked()).toBe(false);
  });

  test("a server on another connection says it in its own row, and the button names it", async () => {
    const list = [localSummary(), sshSummary(forgeId, "Forge", sshState(forgeId, dropped(4)))];
    const { machines } = start(list);
    await act(async () => machines.set(list));
    expect(connections().getAttribute("aria-label")).toMatch(
      /, the server on Forge is newer than this app$/,
    );
    openPage();
    const row = await screen.findByRole("group", { name: "Forge" });
    expect(within(row).getByText(sentence)).toBeTruthy();
    expect(screen.getAllByText(sentence)).toHaveLength(1);
    const both = [
      localSummary(dropped(3)),
      sshSummary(forgeId, "Forge", sshState(forgeId, dropped(4))),
    ];
    await act(async () => machines.set(both));
    expect(connections().getAttribute("aria-label")).toMatch(
      /, 2 servers are newer than this app$/,
    );
  });

  test("a state from the bridge keeps the flag only when it is true", () => {
    expect(readState(dropped(1))).toMatchObject({ state: "connected", dropped: true });
    expect(readState(connectedState(1))).not.toHaveProperty("dropped");
    expect(readState({ ...connectedState(1), dropped: "yes" })).not.toHaveProperty("dropped");
  });
});
