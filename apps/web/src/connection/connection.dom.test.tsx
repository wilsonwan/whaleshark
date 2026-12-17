import { act, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { readState, type MachineState, type ServerState } from "../desktop/server";
import type { MachineSummary } from "../machines/interface";
import type { ConnectionStatus } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { createServerSource } from "../sessions/server-source";
import { renderApp } from "../test/app";
import { renderNotice } from "../test/connection-notice";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { connectedState, fakeServer, machine, onLocal, socket } from "../test/server";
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
    renderApp({ source });
    expect(connectionText()).toBe("Sample data");
    expect(screen.getByText("A sample session")).toBeTruthy();
  });

  test.each<[string, ServerState, string]>([
    ["connecting", { state: "connecting", ...onLocal }, "Connecting"],
    ["not-running, never connected", notRunning(false), "Server not running"],
    ["not-running, connected before", notRunning(true), "Reconnecting"],
    ["unavailable, never connected", unavailable(false), "Cannot reach the server"],
    ["incompatible", incompatible(2, 1), "Server incompatible"],
  ])("shows %s as its text", async (_name, state, text) => {
    await renderOnServer(state);
    expect(connectionText()).toBe(text);
  });

  test("shows the machine's name once connected, and follows a change of name", async () => {
    const { fake } = await renderOnServer(connectedState(1));
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [machine("forge", 1)] });
    });
    await flush();
    expect(connectionText()).toBe("Connected to forge");
    expect(connectionButton().dataset.connectionTone).toBe("connected");
    act(() => fake.changed(1, "e", 1, 2, [machine("anvil", 2)]));
    expect(connectionText()).toBe("Connected to anvil");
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
    expect(connectionText()).toBe("Server needs an update");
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
    expect(
      area.getByText("The server on this computer is too old for this app. Update the server."),
    ).toBeTruthy();
    expect(area.getByText("Server version 0.0.1")).toBeTruthy();
  });

  test("shows that no server is running, and Try again asks for an attempt", async () => {
    const { fake, user } = await noticeOnServer(notRunning(false));
    const area = within(notice());
    expect(area.getByText("No Whaleshark server is running on this computer.")).toBeTruthy();
    expect(area.getByText(/A server that is updating its database also refuses/)).toBeTruthy();
    await user.click(area.getByRole("button", { name: "Try again" }));
    expect(fake.retry).toHaveBeenCalledOnce();
  });

  test("shows that the server cannot be reached, with the message", async () => {
    const { fake, user } = await noticeOnServer(unavailable(false));
    const area = within(notice());
    expect(area.getByText("Cannot reach the server.")).toBeTruthy();
    expect(area.getByText(/Permission denied/)).toBeTruthy();
    await user.click(area.getByRole("button", { name: "Try again" }));
    expect(fake.retry).toHaveBeenCalledOnce();
  });

  test.each([
    [1, 2, "Update the server"],
    [2, 1, "Update this app"],
  ])(
    "with a server on protocol %i and the app on %i, says: %s",
    async (serverProtocol, appProtocol, advice) => {
      const { fake, user } = await noticeOnServer(incompatible(serverProtocol, appProtocol));
      const area = within(notice());
      expect(area.getByText("This app and the server cannot work together.")).toBeTruthy();
      expect(area.getByText(advice)).toBeTruthy();
      expect(
        area.getByText(
          `The server speaks protocol ${serverProtocol}, and this app speaks protocol ${appProtocol}. Server version 3.1.0.`,
        ),
      ).toBeTruthy();
      await user.click(area.getByRole("button", { name: "Try again" }));
      expect(fake.retry).toHaveBeenCalledOnce();
    },
  );

  test("shows nothing while the first attempt runs", async () => {
    await noticeOnServer({ state: "connecting", ...onLocal });
    noNotice();
  });
});

describe("the sidebar and Projects page", () => {
  test("an empty directory has an empty Projects page, also after the connection is lost", async () => {
    const { fake, user } = await renderOnServer(connectedState(1));
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [machine("forge", 1)] });
    });
    await flush();
    act(() => fake.setState(notRunning(true)));
    expect(connectionText()).toBe("Reconnecting");
    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("open projects{Enter}");
    const page = await screen.findByRole("dialog", { name: "Projects" });
    expect(within(page).getByText("No projects")).toBeTruthy();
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
    return within(await screen.findByRole("dialog", { name: "Connections" }));
  }

  test("in the desktop app, shows this computer with its state, name, socket and versions", async () => {
    const { fake, user } = await renderOnServer(connectedState(1, "0.4.0"));
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [machine("forge", 1)] });
    });
    await flush();
    const page = await openPage(user);
    const row = within(page.getByRole("group", { name: "forge" }));
    expect(row.getByText("Connected")).toBeTruthy();
    expect(row.getByText("Host name").nextSibling?.textContent).toBe("forge");
    expect(row.getByText(socket)).toBeTruthy();
    expect(row.getByText("0.4.0")).toBeTruthy();
    const terms = row.getAllByRole("term").map((term) => term.textContent);
    expect(terms).toEqual([
      "Host name",
      "Socket",
      "Server version",
      "Server protocol",
      "App protocol",
    ]);
    expect(row.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("when the server cannot be reached, shows the message and Try again", async () => {
    const { fake, user } = await renderOnServer(unavailable(false));
    const page = await openPage(user);
    const row = within(page.getByRole("group", { name: "This computer" }));
    expect(row.getByText("Cannot reach the server")).toBeTruthy();
    expect(row.getByText(/Permission denied/)).toBeTruthy();
    expect(row.queryByText("Server version")).toBeNull();
    await user.click(row.getByRole("button", { name: "Try again" }));
    expect(fake.retry).toHaveBeenCalledOnce();
  });

  test("when incompatible, shows the server's version and both protocols", async () => {
    const { user } = await renderOnServer(incompatible(2, 1));
    const page = await openPage(user);
    const row = within(page.getByRole("group", { name: "This computer" }));
    expect(row.getByText("Server incompatible")).toBeTruthy();
    expect(row.getByText("3.1.0")).toBeTruthy();
    expect(row.getByText("Server protocol").nextSibling?.textContent).toBe("2");
    expect(row.getByText("App protocol").nextSibling?.textContent).toBe("1");
  });

  test("in a plain browser, says it shows sample data", async () => {
    const { user } = renderApp();
    const page = await openPage(user);
    expect(
      page.getByText("This window shows sample data. It is not connected to a server."),
    ).toBeTruthy();
    for (const text of ["App protocol", "App version", "Server in this app", "Install the server"])
      expect(page.queryByText(text)).toBeNull();
    expect(screen.queryByRole("note", { name: /Instance/ })).toBeNull();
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

  test.each<[string, ServerState, string, string]>([
    ["needs-person auth", needsPerson("auth"), "Sign-in needed", "failed"],
    [
      "needs-person host-key-changed",
      needsPerson("host-key-changed"),
      "Host key changed",
      "failed",
    ],
    [
      "not-installed old",
      sshState(forge, { state: "not-installed", reason: "old" }),
      "Server needs an update",
      "failed",
    ],
  ])("the button shows %s in words and a dot", async (_name, state, text, tone) => {
    await renderOnMachine(state, renderApp);
    expect(connectionText()).toBe(text);
    expect(connectionButton().dataset.connectionTone).toBe(tone);
  });

  test.each<[string, ServerState, string, RegExp]>([
    [
      "needs-person auth",
      needsPerson("auth"),
      "Forge needs you to sign in.",
      /Press Connect to sign in/,
    ],
    [
      "needs-person host-key-changed",
      needsPerson("host-key-changed"),
      "The host key of Forge has changed.",
      /remove the old key from your known_hosts file/,
    ],
  ])(
    "the notice for %s names the machine, quotes the message and tells what to do",
    async (_n, state, title, advice) => {
      const { machines, user } = await renderOnMachine(state);
      const area = within(notice());
      expect(area.getByText(title)).toBeTruthy();
      if (state.state === "needs-person" && state.reason === "host-key-changed") {
        expect(area.getByText(/SHA256:/).textContent).toBe(changed);
        expect(area.queryByRole("button", { name: /trust|accept|replace|remove/i })).toBeNull();
      } else
        expect(area.getByText(/Permission denied \(publickey\)\./).textContent).toBe(
          "ada@forge: Permission denied (publickey).\nTry another key.",
        );
      expect(area.getByText(advice)).toBeTruthy();
      await user.click(area.getByRole("button", { name: "Connect" }));
      expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forge);
    },
  );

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

  test("the notice for a server that is not running names the machine", async () => {
    await renderOnMachine(sshState(forge, { state: "not-running", connectedBefore: false }));
    expect(within(notice()).getByText("No Whaleshark server is running on Forge.")).toBeTruthy();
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
    expect(area.getByText("Cannot reach Forge.")).toBeTruthy();
    expect(area.getByText(/Cannot find forge\.ts\.net/).textContent).toBe(
      "Cannot find forge.ts.net\nForge is a Tailscale address.",
    );
  });

  test("a machine the list does not have is named by its address", async () => {
    const fake = fakeServer(sshState(forge, { state: "not-running", connectedBefore: false }));
    renderNotice({ source: createServerSource(fake.server), desktop: { server: fake.server } });
    await flush();
    expect(
      within(notice()).getByText(`No Whaleshark server is running on ssh://${forge}.`),
    ).toBeTruthy();
  });
});

describe("a server newer than this app", () => {
  const app = { version: "2.0.1" };
  const local =
    "This server is newer than this app, so some things may be missing. Update this app.";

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

  const notices = () => screen.queryAllByRole("region", { name: "Newer server" });

  test("one notice names both versions, and a dismissed one comes back only on the next connection that drops something", async () => {
    const { user, machines } = start([localSummary(connectedState(1, "2.1.0"))]);
    await act(async () => machines.set([localSummary(connectedState(1, "2.1.0"))]));
    expect(notices()).toEqual([]);
    await act(async () => machines.set([localSummary(dropped(1))]));
    await act(async () => machines.set([localSummary(dropped(1))]));
    expect(notices()).toHaveLength(1);
    const notice = within(notices()[0]!);
    expect(notice.getByText(local)).toBeTruthy();
    expect(notice.getByText("Server 2.1.0, app 2.0.1.")).toBeTruthy();
    await user.click(notice.getByRole("button", { name: "Dismiss" }));
    expect(notices()).toEqual([]);
    await act(async () => machines.set([localSummary(dropped(1))]));
    expect(notices()).toEqual([]);
    await act(async () => machines.set([localSummary(connectedState(2, "2.1.0"))]));
    expect(notices()).toEqual([]);
    await act(async () => machines.set([localSummary(dropped(2))]));
    expect(notices()).toHaveLength(1);
    expect(screen.getByText(local)).toBeTruthy();
  });

  test("a server on another connection is named in the notice", async () => {
    const list = [localSummary(), sshSummary(forgeId, "Forge", sshState(forgeId, dropped(4)))];
    const { machines } = start(list);
    await act(async () => machines.set(list));
    expect(notices()).toHaveLength(1);
    expect(
      screen.getByText(
        "The server on Forge is newer than this app, so some things may be missing. Update this app.",
      ),
    ).toBeTruthy();
  });

  test("a state from the bridge keeps the flag only when it is true", () => {
    expect(readState(dropped(1))).toMatchObject({ state: "connected", dropped: true });
    expect(readState(connectedState(1))).not.toHaveProperty("dropped");
    expect(readState({ ...connectedState(1), dropped: "yes" })).not.toHaveProperty("dropped");
  });
});
