import { act, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import type { ServerState } from "../desktop/server";
import type { ConnectionStatus } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { createServerSource } from "../sessions/server-source";
import { renderApp } from "../test/app";
import { fakeMachines, localSummary, sshState, sshSummary } from "../test/machines";
import { connectedState, fakeServer, machine, onLocal, socket } from "../test/server";
import { project, session } from "../test/sessions";

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

/** Renders the app on a server source whose fake part is in the given state. */
async function renderOnServer(state: ServerState) {
  const fake = fakeServer(state);
  const source = createServerSource(fake.server);
  const rendered = renderApp({ source });
  await flush();
  return { ...rendered, fake };
}

function connectionButton() {
  return screen.getByRole("button", { name: /^Connections: / });
}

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
    expect(connectionButton().textContent).toBe("Sample data");
    expect(connectionButton().getAttribute("aria-label")).toBe("Connections: Sample data");
    expect(screen.getByText("A sample session")).toBeTruthy();
  });

  test.each<[string, ServerState, string]>([
    ["connecting", { state: "connecting", ...onLocal }, "Connecting"],
    ["not-running, never connected", notRunning(false), "Server not running"],
    ["not-running, connected before", notRunning(true), "Reconnecting"],
    ["unavailable, connected before", unavailable(true), "Reconnecting"],
    ["unavailable, never connected", unavailable(false), "Cannot reach the server"],
    ["incompatible", incompatible(2, 1), "Server incompatible"],
  ])("shows %s as its text", async (_name, state, text) => {
    await renderOnServer(state);
    expect(connectionButton().textContent).toBe(text);
  });

  test("shows the machine's name once connected, and follows a change of name", async () => {
    const { fake } = await renderOnServer(connectedState(1));
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [machine("forge", 1)] });
    });
    await flush();
    expect(connectionButton().textContent).toBe("Connected to forge");
    expect(connectionButton().dataset.connectionTone).toBe("connected");
    act(() => fake.changed(1, "e", 1, 2, [machine("anvil", 2)]));
    expect(connectionButton().textContent).toBe("Connected to anvil");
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
    expect(connectionButton().textContent).toBe("Server needs an update");
    expect(
      within(listArea()).getByText(
        "The server on this computer is too old for this app. Update the server.",
      ),
    ).toBeTruthy();
    expect(within(listArea()).getByText("Server version 0.0.1")).toBeTruthy();
  });

  test("opens the Connections page", async () => {
    const { user } = await renderOnServer(notRunning(false));
    await user.click(connectionButton());
    expect(await screen.findByRole("dialog", { name: "Connections" })).toBeTruthy();
  });
});

describe("the list area with no data", () => {
  test("shows that no server is running, and Try again asks for an attempt", async () => {
    const { fake, user } = await renderOnServer(notRunning(false));
    const area = within(listArea());
    expect(area.getByText("No Whaleshark server is running on this computer.")).toBeTruthy();
    expect(area.getByText(/A server that is updating its database also refuses/)).toBeTruthy();
    expect(area.queryByText("No sessions yet")).toBeNull();
    await user.click(area.getByRole("button", { name: "Try again" }));
    expect(fake.retry).toHaveBeenCalledOnce();
  });

  test("shows that the server cannot be reached, with the message", async () => {
    const { fake, user } = await renderOnServer(unavailable(false));
    const area = within(listArea());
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
      const { fake, user } = await renderOnServer(incompatible(serverProtocol, appProtocol));
      const area = within(listArea());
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
    await renderOnServer({ state: "connecting", ...onLocal });
    expect(within(listArea()).queryByRole("region", { name: "Connection" })).toBeNull();
    expect(within(listArea()).queryByText("No sessions yet")).toBeNull();
  });

  test("connected with an empty directory shows No sessions yet, and the Projects page its empty state", async () => {
    const { fake, user } = await renderOnServer(connectedState(1));
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [machine("forge", 1)] });
    });
    await flush();
    expect(within(listArea()).getByText("No sessions yet")).toBeTruthy();
    // A lost connection keeps what the source holds.
    act(() => fake.setState(notRunning(true)));
    expect(within(listArea()).getByText("No sessions yet")).toBeTruthy();
    expect(within(listArea()).queryByRole("region", { name: "Connection" })).toBeNull();
    expect(connectionButton().textContent).toBe("Reconnecting");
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
    expect(within(listArea()).queryByRole("region", { name: "Connection" })).toBeNull();
    expect(connectionButton().textContent).toBe("Reconnecting");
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
    const row = within(page.getByRole("group", { name: "This computer" }));
    expect(row.getByText("This computer")).toBeTruthy();
    expect(row.getByText("Connected to forge")).toBeTruthy();
    expect(row.getByText("forge")).toBeTruthy();
    expect(row.getByText(socket)).toBeTruthy();
    expect(row.getByText("0.4.0")).toBeTruthy();
    const terms = row.getAllByRole("term").map((term) => term.textContent);
    expect(terms).toEqual([
      "State",
      "Machine name",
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
    expect(page.queryByRole("group", { name: "This computer" })).toBeNull();
  });
});

describe("a machine reached over SSH", () => {
  const forge = "0123456789ab";

  async function renderOnMachine(state: ServerState, name = "Forge") {
    const fake = fakeServer(state);
    const machines = fakeMachines([localSummary(), sshSummary(forge, name, state)]);
    const source = createServerSource(fake.server);
    const rendered = renderApp({
      source,
      desktop: { server: fake.server, machines: machines.part },
    });
    await flush();
    return { ...rendered, fake, machines };
  }

  const fingerprint = "SHA256:" + "A".repeat(43);
  const changed = [
    "The host key of forge.example has changed. Someone may be intercepting the connection, or the machine was reinstalled. Whaleshark will not connect to it.",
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
      "needs-person host-key-unknown",
      needsPerson("host-key-unknown"),
      "Host key not known",
      "failed",
    ],
    [
      "needs-person host-key-changed",
      needsPerson("host-key-changed"),
      "Host key changed",
      "failed",
    ],
    [
      "not-installed missing",
      sshState(forge, { state: "not-installed", reason: "missing" }),
      "Server not installed",
      "failed",
    ],
    [
      "not-installed old",
      sshState(forge, { state: "not-installed", reason: "old" }),
      "Server needs an update",
      "failed",
    ],
  ])("the button shows %s in words and a dot", async (_name, state, text, tone) => {
    await renderOnMachine(state);
    expect(connectionButton().textContent).toBe(text);
    expect(connectionButton().getAttribute("aria-label")).toBe(`Connections: ${text}`);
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
      "needs-person host-key-unknown",
      needsPerson("host-key-unknown"),
      "The host key of Forge is not known.",
      /Press Connect to check the host key/,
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
      const area = within(listArea());
      expect(area.getByText(title)).toBeTruthy();
      if (state.state === "needs-person" && state.reason === "host-key-changed") {
        expect(area.getByText(/SHA256:/).textContent).toBe(changed);
        expect(area.queryByRole("button", { name: /trust|accept|replace|remove/i })).toBeNull();
      } else
        expect(area.getByText(/Permission denied \(publickey\)\./).textContent).toBe(
          "ada@forge: Permission denied (publickey).\nTry another key.",
        );
      expect(area.getByText(advice)).toBeTruthy();
      expect(area.queryByText("No sessions yet")).toBeNull();
      await user.click(area.getByRole("button", { name: "Connect" }));
      expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forge);
    },
  );

  test.each<[string, ServerState, string, string]>([
    [
      "missing",
      sshState(forge, { state: "not-installed", reason: "missing" }),
      "Whaleshark is not installed on Forge.",
      "Install the server there. This app checks again every 5 minutes.",
    ],
    [
      "old",
      sshState(forge, { state: "not-installed", reason: "old" }),
      "The server on Forge is too old for this app. Update the server.",
      "This app checks again every 5 minutes.",
    ],
  ])("the notice for a server that is %s", async (_name, state, title, advice) => {
    const { machines, user } = await renderOnMachine(state);
    const area = within(listArea());
    expect(area.getByText(title)).toBeTruthy();
    expect(area.getByText(advice)).toBeTruthy();
    await user.click(area.getByRole("button", { name: "Try again" }));
    expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forge);
  });

  test("the notice for a server that is not running names the machine", async () => {
    await renderOnMachine(sshState(forge, { state: "not-running", connectedBefore: false }));
    expect(within(listArea()).getByText("No Whaleshark server is running on Forge.")).toBeTruthy();
  });

  test("the notice for a machine that cannot be reached names it and keeps the lines of the message", async () => {
    await renderOnMachine(
      sshState(forge, {
        state: "unavailable",
        message: "Cannot find forge.ts.net\nForge is a Tailscale address.",
        connectedBefore: false,
      }),
    );
    const area = within(listArea());
    expect(area.getByText("Cannot reach Forge.")).toBeTruthy();
    expect(area.getByText(/Cannot find forge\.ts\.net/).textContent).toBe(
      "Cannot find forge.ts.net\nForge is a Tailscale address.",
    );
  });

  test("a machine the list does not have is named by its address", async () => {
    const fake = fakeServer(sshState(forge, { state: "not-running", connectedBefore: false }));
    renderApp({ source: createServerSource(fake.server), desktop: { server: fake.server } });
    await flush();
    expect(
      within(listArea()).getByText(`No Whaleshark server is running on ssh://${forge}.`),
    ).toBeTruthy();
  });

  test("this computer keeps its own words in the notice", async () => {
    await renderOnServer(notRunning(false));
    expect(
      within(listArea()).getByText("No Whaleshark server is running on this computer."),
    ).toBeTruthy();
  });
});
