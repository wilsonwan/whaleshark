import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { openSettings } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import type { ReleaseNotes } from "./desktop";
import { closeHelp, openHelp } from "./dialogs";

const releases = "https://github.com/wilsonwan/whaleshark/releases";
const opened = vi.fn();
const read = vi.fn<() => Promise<ReleaseNotes>>();
const desktop = { app: { version: "1.2.3" }, releaseNotes: { read } };

beforeEach(() => {
  localStorage.clear();
  opened.mockReset();
  read.mockReset();
  vi.stubGlobal("open", opened);
});
afterEach(() => {
  vi.unstubAllGlobals();
  act(() => closeHelp());
});

const shown = async () => within(await screen.findByRole("dialog", { name: /^What's new/ }));

test("the notes are asked for only when What's new opens, and show after loading", async () => {
  const reply = deferred<ReleaseNotes>();
  read.mockReturnValue(reply.promise);
  const { user } = renderApp({ desktop });
  expect(read).not.toHaveBeenCalled();
  act(() => openHelp("notes"));
  const dialog = await shown();
  expect(dialog.getByRole("status").textContent).toBe("Loading the release notes…");
  expect(read).toHaveBeenCalledOnce();
  await act(async () => reply.resolve({ notes: "## Added\n\n- A *new* page" }));
  expect(dialog.getByRole("heading", { name: "Added" })).toBeTruthy();
  expect(dialog.getByRole("listitem").textContent).toBe("A new page");
  await user.click(dialog.getByRole("button", { name: "Open the release page" }));
  expect(opened).toHaveBeenCalledExactlyOnceWith(
    releases + "/tag/v1.2.3",
    "_blank",
    "noopener,noreferrer",
  );
});

test("hostile notes stay text: no HTML, no image, no script link, and hidden characters show", async () => {
  read.mockResolvedValue({
    notes: [
      "<img src=x onerror=alert(1)><script>alert(2)</script>",
      "![pixel](https://example.com/track.png)",
      "[run](javascript:alert(3)) [file](file:///etc/passwd) [page](https://example.com/)",
      "a\u202eb",
    ].join("\n\n"),
  });
  renderApp({ desktop });
  act(() => openHelp("notes"));
  const notes = await (await shown()).findByRole("region", { name: "Release notes" });
  expect(notes.textContent).toContain("<script>alert(2)</script>");
  expect(notes.querySelector("img, script, iframe, style")).toBeNull();
  const links = within(notes).getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "https://example.com/track.png",
    "https://example.com/",
  ]);
  for (const link of links) expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  expect(notes.querySelector("[data-hidden-character='U+202E']")).toBeTruthy();
});

test("each failure says what happened, and only one that may pass can be retried", async () => {
  read
    .mockResolvedValueOnce({ failure: "offline" })
    .mockResolvedValueOnce({ failure: "unreadable" })
    .mockResolvedValueOnce({ failure: "missing" });
  const { user } = renderApp({ desktop });
  act(() => openHelp("notes"));
  const dialog = await shown();
  await dialog.findByText("The release notes could not be loaded: no connection to GitHub.");
  expect(dialog.getByRole("button", { name: "Open the release page" })).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Retry" }));
  await dialog.findByText("The release notes could not be read.");
  await user.click(dialog.getByRole("button", { name: "Retry" }));
  await dialog.findByText("GitHub has no release for this version.");
  expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();
  await user.click(dialog.getByRole("button", { name: "Open the releases page" }));
  expect(opened).toHaveBeenLastCalledWith(releases, "_blank", "noopener,noreferrer");
});

test("a development build, empty notes and a plain browser each say why there is nothing to read", async () => {
  read.mockResolvedValueOnce({ failure: "development" }).mockResolvedValueOnce({ notes: " \n" });
  const first = renderApp({ desktop });
  act(() => openHelp("notes"));
  await (await shown()).findByText(/^This is your own build, not a release/);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  act(() => closeHelp());
  act(() => openHelp("notes"));
  await (await shown()).findByText("This release has no notes.");
  act(() => closeHelp());
  first.unmount();
  renderApp();
  act(() => openHelp("notes"));
  const dialog = await shown();
  expect(dialog.getByRole("status").textContent).toMatch(/^A browser does not know which version/);
  expect(dialog.getByRole("button", { name: "Open the releases page" })).toBeTruthy();
});

test("opened from About it lies over Settings, marks the notes read, and Escape goes back to its button", async () => {
  writeSavedSetting("shown.notes", "1.0.0");
  read.mockResolvedValue({ notes: "Hello" });
  const { user } = renderApp({ desktop });
  act(() => openSettings("about", "What's new"));
  const about = await screen.findByRole("dialog", { name: "About" });
  const row = within(about.querySelector<HTMLElement>('[data-setting-name="What\'s new"]')!);
  await user.click(row.getByRole("button", { name: "Open" }));
  await (await shown()).findByText("Hello");
  expect(readSavedSetting("shown.notes")).toBe("1.2.3");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /^What's new/ })).toBeNull());
  expect(screen.getByRole("dialog", { name: "About" })).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(row.getByRole("button", { name: "Open" })),
  );
});
