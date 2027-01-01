import { act, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { windowsShellFeature, type WindowsShell } from "@whaleshark/protocol";
import { createWorkspace, openSettings, renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { connectedState, fakeServer, liveSource, result } from "../test/server";

const bash = "D:\\Git Tools\\bin\\bash.exe";
const modern = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const setting = (
  seq: number,
  windowsShell: WindowsShell = "auto",
  git: string | null = null,
  pwsh: string | null = modern,
) =>
  ({
    kind: "settings",
    id: "machine",
    seq,
    data: {
      defaultPermissionMode: "auto",
      defaultProjectTrust: "ask",
      onlyHere: [] as string[],
      windowsShell,
      windowsShells: {
        pwsh,
        powershell: null,
        "git-bash": git,
        effective: windowsShell === "git-bash" && git ? "git-bash" : pwsh ? "pwsh" : null,
      },
    },
  }) as const;
const picker = () => screen.getByRole("combobox", { name: "Shell" });

test("one Windows server shows paths, updates after installation, and keeps the confirmed value after a refusal", async () => {
  const { source, fake } = await liveSource({
    entities: [setting(1)],
    state: connectedState(1, "1", [windowsShellFeature]),
  });
  const { user } = renderApp({ source, desktop: { platform: "linux" } });
  act(() => openSettings("sessions"));
  await screen.findByText("Automatic uses PowerShell 7.");
  expect(screen.getByText(modern, { exact: false })).toBeTruthy();
  expect(screen.getByText(/Install Git for Windows with Git Bash/)).toBeTruthy();
  await user.click(picker());
  expect(
    (await screen.findByRole("option", { name: /Git Bash/ })).getAttribute("aria-disabled"),
  ).toBe("true");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Check again" }));
  expect(screen.getByText("Checking…")).toBeTruthy();
  await act(async () => {
    fake.changed(1, "e1", 1, 2, [setting(2, "auto", bash)]);
    fake.replyTo("settings.checkWindowsShells", result({}));
  });
  expect(screen.getByText(bash, { exact: false })).toBeTruthy();
  await user.click(picker());
  await user.click(await screen.findByRole("option", { name: "Git Bash" }));
  expect(screen.getByText("Saving…")).toBeTruthy();
  await act(async () =>
    fake.replyTo("settings.update", { outcome: "error", code: "failed", message: "Try later." }),
  );
  expect(picker().textContent).toContain("Automatic");
  expect(screen.getByRole("alert").textContent).toContain("Try later.");
  await act(async () => fake.changed(1, "e1", 2, 3, [setting(3, "git-bash")]));
  expect(picker().textContent).toContain("Git Bash");
  expect(
    screen.getByText("Git Bash is no longer installed. Using Automatic (PowerShell 7)."),
  ).toBeTruthy();
  await user.click(picker());
  await user.click(await screen.findByRole("option", { name: "Automatic" }));
  expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
    windowsShell: "auto",
  });
  await act(async () => {
    fake.changed(1, "e1", 3, 4, [setting(4, "auto", bash, null)]);
    fake.replyTo("settings.update", result({}));
  });
  expect(screen.getByText("Automatic cannot find a shell.")).toBeTruthy();
  expect(screen.queryByText(/no longer installed/)).toBeNull();
});

test("All has no shell and the choice goes only to the selected computer", async () => {
  const local = localSummary(connectedState(1), { name: "desk" });
  const state = connectedState(1, "1", [windowsShellFeature], forgeId);
  const machines = fakeMachines([local, sshSummary(forgeId, "harbor", undefined, { state })]);
  const desk = fakeServer(local.state, true);
  const harbor = fakeServer(state, true);
  machines.part.server = (id) => (id === "local" ? desk.server : harbor.server);
  const desktop = { machines: machines.part, server: desk.server };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  await waitFor(() => {
    for (const fake of [desk, harbor]) expect(fake.waiting()).toContain("directory.subscribe");
  });
  await act(async () => {
    for (const fake of [desk, harbor])
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [setting(1, "auto", bash)] });
  });
  act(() => openSettings("sessions"));
  const scope = (await screen.findAllByRole("combobox", { name: "Applies to" }))[0]!;
  expect(screen.queryByText("Terminals")).toBeNull();
  await user.click(scope);
  await user.click(await screen.findByRole("option", { name: "harbor" }));
  await user.click(picker());
  await user.click(await screen.findByRole("option", { name: "Git Bash" }));
  expect(desk.waiting()).not.toContain("settings.update");
  expect(harbor.requests.find((r) => r.method === "settings.update")?.params).toEqual({
    windowsShell: "git-bash",
  });
  await act(async () => {
    harbor.changed(1, "e", 1, 2, [setting(2, "git-bash", bash)]);
    harbor.replyTo("settings.update", result({}));
  });
  expect(picker().textContent).toContain("Git Bash");
});

test.each(["linux", "macos", "windows"] as const)(
  "without negotiation on %s even cached shell fields are ignored",
  async (platform) => {
    const { source, fake } = await liveSource({ entities: [setting(1)] });
    renderApp({ source, desktop: { platform } });
    act(() => openSettings("sessions"));
    await screen.findByRole("group", { name: "Sessions" });
    expect(screen.queryByText("Terminals")).toBeNull();
    expect(source.getState()?.settings?.windowsShell).toBeUndefined();
    expect((await source.checkWindowsShells()).ok).toBe(false);
    expect((await source.updateSettings({ windowsShell: "pwsh" })).ok).toBe(false);
    expect(fake.requests.some((r) => r.method.startsWith("settings."))).toBe(false);
  },
);
