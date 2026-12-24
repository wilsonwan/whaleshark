import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { readDesktop, type Desktop, type DesktopSetup } from "../desktop/desktop";
import { closeHelp } from "../help/dialogs";
import type { LicenceList } from "../licences";
import { createWorkspace } from "../machines/workspace";
import { openSettings } from "../shell/overlays";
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
import { agent, fakeServer, liveSource, machine, result } from "../test/server";
import { findSettings, settingsItems } from "./search";

const repository = "https://github.com/wilsonwan/whaleshark";

afterEach(() => {
  vi.doUnmock("../licences/data");
  vi.unstubAllGlobals();
  act(() => closeHelp());
});

async function about() {
  act(() => openSettings("about"));
  return screen.findByRole("dialog", { name: "About" });
}

const rowOf = (page: HTMLElement, name: string) =>
  within(page.querySelector<HTMLElement>(`[data-setting-name="${CSS.escape(name)}"]`)!);

function desktopApp(changes: Partial<Desktop> = {}) {
  const forgeState = sshState(forgeId, {
    state: "connected",
    connection: 1,
    server: { name: "whaleshark-server", version: "0.7.0" },
    protocol: 1,
    features: [],
  });
  const machines = fakeMachines([
    localSummary(connectedState(1)),
    sshSummary(forgeId, "Forge", forgeState),
    sshSummary(anvilId, "Anvil"),
  ]);
  const forge = fakeServer(forgeState);
  const local = machines.part.server("local");
  const anvil = machines.part.server(anvilId);
  machines.part.server = (id) => ({ [forgeId]: forge.server, [anvilId]: anvil })[id] ?? local;
  const desktop: Desktop = {
    platform: "linux",
    app: { version: "1.2.3" },
    server: local,
    machines: machines.part,
    logs: { open: async () => "" },
    ...changes,
  };
  return { ...renderApp({ desktop, workspace: createWorkspace(desktop) }), forge };
}

test("each connection shows by name with its server version, while the bug report details number them", async () => {
  const { user, forge } = desktopApp();
  const page = await about();
  await waitFor(() => expect(forge.waiting()).toContain("directory.subscribe"));
  await act(async () =>
    forge.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [machine("server", 1)] }),
  );
  const connections = within(await within(page).findByRole("region", { name: "Connections" }));
  await waitFor(() => expect(connections.getByText("Server 0.7.0")).toBeTruthy());
  expect(connections.getByText("Forge")).toBeTruthy();
  expect(connections.getByText("Anvil").nextElementSibling?.textContent).toBe("Not connected");
  await user.click(
    rowOf(page, "Copy details for a bug report").getByRole("button", { name: "Copy" }),
  );
  await waitFor(() =>
    expect(rowOf(page, "Copy details for a bug report").getByText("Copied")).toBeTruthy(),
  );
  const details = await navigator.clipboard.readText();
  expect(details).toContain(
    "- connection 2: server 0.7.0, protocol 1\n- connection 3: Not connected",
  );
  expect(details).not.toMatch(/forge|anvil|this computer|ssh:|example|0123456789ab|\//i);
});

test("what a check found out about a computer is in the bug report details, not in Connections", async () => {
  const done = async () => ({ ok: true as const });
  const setup: DesktopSetup = {
    jobs: async () => [],
    resume: done,
    probe: async (id) => ({
      ok: true,
      report: {
        current: "0.7.0",
        ...(id === forgeId && {
          system: {
            os: "Linux",
            arch: "x86_64",
            libc: "glibc 2.28",
            free: 1_000_000,
            systemd: true,
            tools: ["tar"],
            fetch: "curl",
            linger: "no",
          },
        }),
      },
    }),
    install: done,
    update: done,
    hurryUpdate: done,
    updateStops: async () => false,
    cancelUpdate: done,
    cancelInstall: done,
    rollbackPreview: done,
    rollback: done,
    enableLinger: done,
    onProgress: () => () => {},
  };
  const { user } = desktopApp({ setup });
  act(() => openSettings("connections"));
  const connections = within(await screen.findByRole("dialog", { name: "Connections" }));
  await connections.findByRole("button", { name: "Keep it running" });
  for (const button of connections.getAllByRole("button", { expanded: false }))
    if (button.textContent?.includes("Forge")) await user.click(button);
  expect(connections.getByText("Server version")).toBeTruthy();
  expect(connections.queryByText(/glibc|x86_64|GB free|protocol/)).toBeNull();
  const page = await about();
  await user.click(
    rowOf(page, "Copy details for a bug report").getByRole("button", { name: "Copy" }),
  );
  await waitFor(async () =>
    expect(await navigator.clipboard.readText()).toMatch(
      /- connection 2: .*, Linux, x86_64, glibc 2\.28/,
    ),
  );
});

test("About shows the full version of a nightly build", async () => {
  const version = "0.0.1-nightly.20261222.1";
  renderApp({ desktop: { app: { version } } });
  expect(within(await about()).getByText(`Version ${version}`)).toBeTruthy();
});

test("the details hold the version of each agent", async () => {
  const { source, fake } = await liveSource();
  const { user } = renderApp({ source, desktop: { app: { version: "1.2.3" } } });
  const page = await about();
  await waitFor(() => expect(fake.waiting()).toContain("agents.list"));
  const agents = [{ ...agent("fake", "Fake agent"), version: "2.1" }];
  await act(async () => fake.replyTo("agents.list", result({ agents })));
  await user.click(rowOf(page, "Copy details for a bug report").getByRole("button"));
  expect(await navigator.clipboard.readText()).toContain("- connection 1: Fake agent 2.1");
});

test("Report a problem opens the Help menu's dialog over About, and Source code opens in the browser", async () => {
  const opened = vi.fn();
  vi.stubGlobal("open", opened);
  const { user } = desktopApp();
  const page = await about();
  const report = rowOf(page, "Report a problem").getByRole("button", { name: "Report…" });
  await user.click(report);
  const dialog = await screen.findByRole("dialog", { name: "Report a problem" });
  expect(within(dialog).getByRole("button", { name: "Open on GitHub" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Report a problem" })).toBeNull(),
  );
  await waitFor(() => expect(document.activeElement).toBe(report));
  expect(opened).not.toHaveBeenCalled();
  await user.click(rowOf(page, "Source code").getByRole("button", { name: "Open" }));
  expect(opened).toHaveBeenCalledExactlyOnceWith(repository, "_blank", "noopener,noreferrer");
});

test("Licence shows Whaleshark's own licence, and Back returns to its row", async () => {
  const licences: LicenceList = { own: "The project's own text", entries: [] };
  vi.doMock("../licences/data", () => ({ licences }));
  const { user } = desktopApp();
  const page = await about();
  await user.click(rowOf(page, "Licence").getByRole("button", { name: "View" }));
  const licence = within(await screen.findByRole("dialog", { name: "Licence" }));
  expect((await licence.findByRole("region", { name: "Licence of Whaleshark" })).textContent).toBe(
    "The project's own text",
  );
  await user.click(licence.getByRole("button", { name: "Back to About" }));
  const back = await screen.findByRole("dialog", { name: "About" });
  await waitFor(() =>
    expect(document.activeElement).toBe(rowOf(back, "Licence").getByRole("button")),
  );
});

test("Settings search finds every row of the page", async () => {
  const state = { revision: 1, automatic: true, canDownload: true, kind: "idle" as const };
  const update = {
    state: async () => state,
    onChange: () => () => {},
    check: vi.fn(),
    later: vi.fn(),
    download: vi.fn(),
    cancel: vi.fn(),
    setAutomatic: vi.fn(),
    busy: () => true,
  };
  const machines = fakeMachines([localSummary(connectedState(1))]);
  const desktop = readDesktop({
    platform: "linux",
    localServer: true,
    app: { version: "1.2.3" },
    server: { ...fakeServer(connectedState(1)).server, dropUpload: vi.fn() },
    machines: machines.part,
    logs: { open: async () => "" },
    update,
  });
  renderApp({ desktop, workspace: createWorkspace(desktop) });
  const page = await about();
  await within(page).findByRole("switch", { name: "Check for updates" });
  await within(page).findByRole("region", { name: "Connections" });
  const names = [...page.querySelectorAll("[data-setting-name]")].map((row) =>
    row.getAttribute("data-setting-name"),
  );
  expect(names).toEqual(
    settingsItems.filter((item) => item.page === "about").map((item) => item.name),
  );
  for (const [query, name] of [
    ["release notes", "What's new"],
    ["whats new", "What's new"],
    ["mit", "Licence"],
    ["bug", "Report a problem"],
    ["repository", "Source code"],
    ["server versions", "Connections"],
  ])
    expect(findSettings(query!, "linux").map((item) => item.name)).toContain(name);
});
