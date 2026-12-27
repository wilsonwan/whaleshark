import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands/registry";
import { readDesktop } from "../desktop/desktop";
import { renderApp, toggleSidebar } from "../test/app";
import { session } from "../test/sessions";
import { allCapabilities, createAgentSource, deferred } from "../test/agents";
import { createMockDictationSource } from "../dictation/mock-source";
import { Draft } from "../composer/drafts";
import { dictate } from "../composer/dictate";
import { addFiles } from "../composer/attachments";
import { failures, type UpdateState } from "./desktop";

const available: UpdateState = {
  kind: "available",
  revision: 1,
  automatic: true,
  canDownload: true,
  version: "1.0.1",
  offerId: 1,
  checked: 1,
  result: "available",
};
const button = (name: string) => screen.getByRole("button", { name });
const releases = "https://github.com/wilsonwan/whaleshark/releases";
function api(linux = true, canDownload = true, running = "1.0.0") {
  let send!: (state: UpdateState) => void;
  const initial = { ...available, canDownload };
  let revision = 1;
  let current = initial;
  let dismissed: string | undefined;
  const off = vi.fn();
  const raw = {
    state: vi.fn(async () => current),
    later: vi.fn((version: string) => {
      dismissed = version;
      current = { ...current, revision: ++revision, dismissed: true };
      send(current);
    }),
    onChange: (listener: typeof send) => {
      send = listener;
      return off;
    },
    busy: vi.fn(() => true),
    download: vi.fn(),
    check: vi.fn(),
    cancel: vi.fn(),
    setAutomatic: vi.fn(),
  };
  const desktop = readDesktop({
    platform: linux ? "linux" : "windows",
    app: { version: running },
    update: raw,
  });
  return {
    desktop,
    raw,
    off,
    emit: (change: Partial<UpdateState>) =>
      act(() => {
        current = { ...initial, revision: ++revision, ...change };
        if (current.kind === "available" && dismissed && current.version === dismissed)
          current.dismissed = true;
        send(current);
      }),
  };
}
afterEach(() => vi.restoreAllMocks());

async function openAbout(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: /^Settings/ }));
  await user.click(await screen.findByRole("button", { name: /^About/ }));
  return within(await screen.findByRole("region", { name: "Updates" }));
}

test("the Settings button and the About entry say in words and with a dot when an update needs the person, and the sidebar holds no notice", async () => {
  const { desktop, emit } = api();
  const { user } = renderApp({ desktop });
  const settings = await screen.findByRole("button", { name: "Settings, update ready" });
  const mark = (element: HTMLElement) => element.querySelector("[data-mark]")?.classList;
  expect(mark(settings)).toContain("bg-working");
  expect(screen.queryByText("Version 1.0.1 is available.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Download and restart" })).toBeNull();
  await user.click(settings);
  const about = await screen.findByRole("button", { name: /^About ?, update ready$/ });
  expect(mark(about)).toContain("bg-working");
  expect(about.getAttribute("aria-current")).toBe("page");
  emit({ kind: "failed", reason: "download" });
  expect(about.textContent).toBe("About, update failed");
  expect(mark(about)).toContain("bg-error");
  for (const quiet of [
    {
      kind: "checking",
      version: undefined,
      offerId: undefined,
      result: undefined,
      checked: undefined,
    },
    { kind: "waiting" },
    { kind: "downloading", received: 1 },
    { kind: "verifying" },
    { kind: "ready" },
    { kind: "idle", result: "current", version: undefined, offerId: undefined },
  ] as Partial<UpdateState>[]) {
    emit(quiet);
    expect(about.textContent).toBe("About");
    expect(mark(about)).toBeUndefined();
    expect(mark(settings)).toBeUndefined();
  }
  emit({ kind: "available" });
  expect(mark(about)).toContain("bg-working");
  await user.click(await screen.findByRole("button", { name: "Later" }));
  expect(mark(about)).toBeUndefined();
  expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
  expect(screen.getByText("Version 1.0.1 is available.")).toBeTruthy();
});

test("Settings opens on About once for each version that is offered or has failed, and the dot stays", async () => {
  const { desktop, emit } = api();
  const { user } = renderApp({ desktop });
  const page = async () => {
    await user.click(screen.getByRole("button", { name: /^Settings/ }));
    const chosen = within(await screen.findByRole("navigation", { name: "Settings pages" }))
      .getAllByRole("button")
      .find((entry) => entry.getAttribute("aria-current") === "page")!.textContent;
    await user.keyboard("{Escape}");
    return chosen;
  };
  await screen.findByRole("button", { name: "Settings, update ready" });
  emit({ version: "1.0.5" });
  expect(await page()).toBe("About, update ready");
  expect(await page()).toBe("General");
  emit({ version: "1.0.5", offerId: 2 });
  expect(await page()).toBe("General");
  expect(button("Settings, update ready")).toBeTruthy();
  emit({ kind: "failed", reason: "download", version: "1.0.5" });
  expect(await page()).toBe("About, update failed");
  expect(await page()).toBe("General");
  emit({ version: "1.0.6" });
  expect(await page()).toBe("About, update ready");
  expect(await page()).toBe("General");
});

test("an update is found, started and followed with the sidebar closed", async () => {
  const { desktop, emit, raw } = api();
  const { user } = renderApp({ desktop });
  await screen.findByRole("button", { name: "Settings, update ready" });
  act(() => toggleSidebar());
  expect(screen.queryByRole("button", { name: /^Settings/ })).toBeNull();
  await user.keyboard("{Control>}k{/Control}");
  await screen.findByRole("option", { name: "Show all commands" });
  await user.keyboard("download and restart");
  await screen.findByRole("option", { name: "Download and restart" });
  await user.keyboard("{Enter}");
  expect(raw.download).toHaveBeenCalledExactlyOnceWith("1.0.1", 1);
  emit({ kind: "downloading", received: 1048576 });
  expect(await screen.findByText("Downloading 1.0.1… 1.0 MiB")).toBeTruthy();
});

test("Later keeps the verified offer in About and takes the mark away, across a reload, until a newer release", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const { desktop, emit, raw, off } = api();
  const first = renderApp({ desktop });
  await openAbout(first.user);
  await screen.findByText("Version 1.0.1 is available.");
  expect(open).not.toHaveBeenCalled();
  button("What's new").focus();
  await first.user.keyboard("{Enter}");
  expect(open).toHaveBeenCalledExactlyOnceWith(
    releases + "/tag/v1.0.1",
    "_blank",
    "noopener,noreferrer",
  );
  await first.user.click(button("Later"));
  expect(raw.later).toHaveBeenCalledExactlyOnceWith("1.0.1", 1);
  first.unmount();
  const { user, unmount } = renderApp({ desktop });
  await waitFor(() => expect(commandById("update.download").available()).toBe(true));
  emit({ offerId: 2 });
  expect(button("Settings")).toBeTruthy();
  await user.keyboard("{Control>},{/Control}");
  await user.click(await screen.findByRole("button", { name: "About" }));
  const settings = within(await screen.findByRole("region", { name: "Updates" }));
  expect(settings.getByText("Version 1.0.1 is available.")).toBeTruthy();
  expect(settings.getByText(/GitHub sees this computer's address/)).toBeTruthy();
  await user.click(settings.getByRole("switch", { name: "Check for updates" }));
  expect(raw.setAutomatic).toHaveBeenCalledWith(false);
  await user.click(settings.getByRole("button", { name: "Check now" }));
  expect(raw.check).toHaveBeenCalledOnce();
  await user.click(settings.getByRole("button", { name: "Download and restart" }));
  expect(raw.download).toHaveBeenCalledWith("1.0.1", 2);
  await user.keyboard("{Escape}");
  emit({ version: "1.0.2", offerId: 3 });
  expect(await screen.findByRole("button", { name: "Settings, update ready" })).toBeTruthy();
  unmount();
  expect(off).toHaveBeenCalled();
  emit({ offerId: 4 });
  expect(commandById("update.check").available()).toBe(false);
});

test("About shows wait, progress with and without total, cancellation, retry and restart", async () => {
  const { desktop, emit, raw } = api();
  const { user } = renderApp({ desktop });
  await openAbout(user);
  fireEvent.click(await screen.findByRole("button", { name: "Download and restart" }));
  expect(raw.download).toHaveBeenCalledWith("1.0.1", 1);
  emit({ kind: "waiting" });
  expect(screen.getByText("Waiting for dictation or upload to finish…")).toBeTruthy();
  emit({ kind: "downloading", received: 1048576 });
  expect(screen.getByText("Downloading 1.0.1… 1.0 MiB")).toBeTruthy();
  emit({ kind: "downloading", received: 1048576, total: 2097152 });
  expect(screen.getByText("Downloading 1.0.1… 1.0 of 2.0 MiB")).toBeTruthy();
  emit({ kind: "verifying" });
  fireEvent.click(button("Cancel"));
  expect(raw.cancel).toHaveBeenCalledOnce();
  emit({ kind: "failed", reason: "checksum", offerId: 2 });
  expect(screen.getByText(failures.checksum)).toBeTruthy();
  fireEvent.click(button("Retry"));
  expect(raw.download).toHaveBeenLastCalledWith("1.0.1", 2);
  fireEvent.click(button("Later"));
  expect(raw.later).toHaveBeenLastCalledWith("1.0.1", 2);
  emit({ kind: "failed", reason: "start", offerId: 2 });
  expect(screen.getByText(failures.start)).toBeTruthy();
  emit({ kind: "failed", reason: "checksum", offerId: 3 });
  expect(screen.getByText(failures.checksum)).toBeTruthy();
  emit({ kind: "ready" });
  expect(screen.getByText("Whaleshark will restart to finish updating.")).toBeTruthy();
  expect(screen.queryByText("Cancel")).toBeNull();
});

test("the keyboard palette retains the offer that was displayed when opened", async () => {
  const { desktop, emit, raw } = api();
  const { user } = renderApp({ desktop });
  await screen.findByRole("button", { name: "Settings, update ready" });
  await user.keyboard("{Control>}k{/Control}");
  await screen.findByRole("option", { name: "Show all commands" });
  await user.keyboard("download and restart");
  await screen.findByRole("option", { name: "Download and restart" });
  emit({ offerId: 2, version: "1.0.2" });
  await user.keyboard("{Enter}");
  expect(raw.download).toHaveBeenCalledExactlyOnceWith("1.0.1", 1);
});

test("An unrecognised Windows install can only check and open the release", async () => {
  const { desktop, emit } = api(false, false);
  const { user } = renderApp({ desktop });
  await openAbout(user);
  await screen.findByRole("button", { name: "What's new" });
  expect(screen.queryByText("Download and restart")).toBeNull();
  expect(commandById("update.download").available()).toBe(false);
  expect(commandById("update.check").available()).toBe(true);
  emit({
    kind: "failed",
    reason: "unsigned",
    result: "failed",
    offerId: undefined,
    version: undefined,
  });
  expect(button("About")).toBeTruthy();
  expect(await screen.findByText(failures.unsigned)).toBeTruthy();
  emit({
    kind: "idle",
    result: "current",
    offerId: undefined,
    version: undefined,
    problem: "interrupted",
  });
  expect(screen.getByText(/Up to date \(checked/)).toBeTruthy();
  expect(screen.getByText(/last update was interrupted/)).toBeTruthy();
});

test.each([
  ["Linux", true],
  ["Windows", false],
])("a nightly on %s is offered a later nightly and never a stable release", async (_, linux) => {
  const nightly = "0.0.1-nightly.20261223.";
  const { desktop, emit, raw } = api(linux, true, nightly + "9");
  const { user } = renderApp({ desktop });
  await waitFor(() => expect(raw.state).toHaveBeenCalled());
  for (const version of [nightly + "8", nightly + "9", nightly + "100", "0.0.2"]) {
    emit({ version });
    expect(button("Settings")).toBeTruthy();
  }
  emit({ version: nightly + "10", offerId: 2 });
  await openAbout(user);
  await screen.findByText(`Version ${nightly}10 is available.`);
  await user.click(button("Download and restart"));
  expect(raw.download).toHaveBeenCalledExactlyOnceWith(nightly + "10", 2);
});

test.each(["0.0.1+abc", "0.0.1-rc.1", "0.0.1-nightly.20261332.1"])(
  "a copy with the version %s, which no release has, is not updated by itself",
  (version) => {
    expect(api(true, true, version).desktop.update).toBeUndefined();
  },
);

test("the plain browser offers only the public releases page", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const { user } = renderApp();
  expect(commandById("update.check").available()).toBe(false);
  await user.click(button("Settings"));
  await user.click(await screen.findByRole("button", { name: "About" }));
  await screen.findByText(
    "This copy of Whaleshark is not updated by itself. Get new versions from the project's releases.",
  );
  await user.click(button("Open releases"));
  expect(open).toHaveBeenCalledExactlyOnceWith(releases, "_blank", "noopener,noreferrer");
});

test("the reader drops malformed, stale and retired events and a late initial result", async () => {
  const { desktop, emit, raw } = api();
  const initial = deferred<typeof available>();
  raw.state.mockImplementationOnce(() => initial.promise);
  const { user } = renderApp({ desktop });
  emit({ version: "999.999.999", offerId: Number.MAX_SAFE_INTEGER });
  await act(async () => initial.resolve(available));
  await openAbout(user);
  for (const change of [
    { revision: 1 },
    { revision: NaN },
    { dismissed: "true" },
    { kind: "waiting", dismissed: true },
    { offerId: 0 },
    { offerId: 1.1 },
    { offerId: Number.MAX_SAFE_INTEGER + 1 },
    { checked: -1 },
    { canDownload: false },
    { automatic: 1 },
    { version: "1.0.0" },
    { version: "1.0.01" },
    { version: "2.0.0+" },
    { version: "1000.0.1" },
    { version: "1.0.1-nightly.20261223.1" },
    { version: "1.2.3/other" },
    { kind: "other" },
    { kind: "idle" },
    { reason: "private" },
    { reason: "offline" },
    { problem: "other" },
    { kind: "downloading", received: -1 },
    { kind: "downloading", received: 2, total: 1 },
    { kind: "downloading", received: 0, total: 0 },
    { kind: "downloading", received: 268435457 },
    { kind: "downloading", received: 0, total: 268435457 },
    { result: "failed" },
    { digest: "bad" },
  ])
    emit(change as Partial<UpdateState>);
  expect(screen.getByText("Version 999.999.999 is available.")).toBeTruthy();
  emit({ kind: "downloading", received: 268435456, total: 268435456 });
  expect(screen.getByText(/256.0 of 256.0 MiB/)).toBeTruthy();
});

test("uploads and dictation hold off a restart while they run, and a refused start reads no file and opens no microphone", async () => {
  const { desktop, raw } = api();
  const source = createAgentSource({ sessions: [session("a")] });
  const start = vi.fn(async () => {
    throw Error();
  });
  const dictation = createMockDictationSource({
    ticker: () => () => {},
    microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
  });
  renderApp({ desktop, source, dictation });
  const first = deferred<ArrayBuffer>();
  const second = deferred<ArrayBuffer>();
  const arrayBuffer = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const add = () =>
    addFiles(
      source,
      new Draft(),
      [{ arrayBuffer, name: "a", type: "text/plain", size: 1 }] as unknown as FileList,
      allCapabilities,
    );
  add();
  add();
  expect(raw.busy).toHaveBeenCalledExactlyOnceWith("upload", true);
  await act(async () => first.resolve(new ArrayBuffer(0)));
  expect(raw.busy).toHaveBeenCalledOnce();
  await act(async () => second.resolve(new ArrayBuffer(1)));
  await waitFor(() => expect(raw.busy).toHaveBeenLastCalledWith("upload", false));
  raw.busy.mockClear();

  const run = (id = "a") =>
    dictate(
      new Draft(),
      { ok: true, source: dictation, machine: "local", name: "machine", chosen: false },
      dictation,
      source,
      id,
      document.createElement("textarea"),
    );
  run("missing");
  expect(raw.busy).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  run();
  expect(raw.busy).toHaveBeenCalledExactlyOnceWith("dictation", true);
  expect(raw.busy).toHaveBeenCalledBefore(start);
  await waitFor(() => expect(raw.busy).toHaveBeenLastCalledWith("dictation", false));

  raw.busy.mockReturnValue(false);
  expect(add()).toContain("restart");
  expect(arrayBuffer).toHaveBeenCalledTimes(2);
  run();
  expect(start).toHaveBeenCalledOnce();
});
