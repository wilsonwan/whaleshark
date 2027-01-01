import { connectedState } from "../test/server";
import { startupDesktop } from "../desktop";
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi, onTestFinished } from "vite-plus/test";
import { createMockFilesSource } from "../test/files";
import { ok, type SessionSource } from "../sessions";
import { createAgentSource, deferred, openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { session } from "../test/sessions";
import { agentItem, userItem } from "../test/timeline";

async function show(features: string[], message = "Watch [the clip](lake.webm).") {
  const source = createAgentSource({
    features,
    sessions: [session("a")],
    timelines: {
      a: [
        userItem(1, "Listen", {
          attachments: [{ id: "a1", name: "lake.wav", kind: "file", size: 42, mediaType: null }],
        }),
        agentItem(2, message),
      ],
    },
  });
  const save = vi.fn(async () => true);
  const close = vi.fn();
  const openMedia = vi.fn<SessionSource["openMedia"]>(async (_, name) =>
    ok({ url: "blob:" + name, save, close }),
  );
  const app = renderApp({
    source: Object.assign(source, { openMedia }),
    files: createMockFilesSource({
      "lake.webm": { hidden: "binary", size: 5_000_000_000 },
      "docs/a.md": { text: "Notes" },
    }),
  });
  await openSession();
  const link = await screen.findByTitle("Open lake.webm");
  return { ...app, openMedia, link, save, close };
}

test("the attachment and the reply start paused, show length, play on press, seek and offer save on failure", async () => {
  const { openMedia, link, user, save, close, unmount } = await show(["media"]);
  const sound = await screen.findByLabelText<HTMLVideoElement>("lake.wav");
  const clip = await screen.findByLabelText<HTMLVideoElement>("lake.webm");
  expect(openMedia).toHaveBeenCalledWith({ attachment: "a1" }, "lake.wav", undefined);
  expect(openMedia).toHaveBeenCalledWith(
    { session: "a", path: "lake.webm" },
    "lake.webm",
    undefined,
  );
  expect(clip.closest("p")).toBeNull();
  for (const element of [sound, clip]) {
    expect(element.autoplay).toBe(false);
    expect(element.preload).toBe("metadata");
    expect(element.paused).toBe(true);
  }
  Object.defineProperty(sound, "duration", { value: 42 });
  fireEvent.durationChange(sound);
  expect(screen.getByText("0:00 / 0:42")).toBeTruthy();
  const play = vi.spyOn(sound, "play").mockResolvedValue();
  await user.click(screen.getByLabelText("Play lake.wav"));
  expect(play).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole("slider", { name: "Time" }), { target: { value: "25000" } });
  expect(sound.currentTime).toBe(25);
  fireEvent.error(clip);
  expect(screen.getByText("This app cannot play this file.")).toBeTruthy();
  await user.click(screen.getByLabelText("Save lake.webm"));
  expect(save).toHaveBeenCalledOnce();
  await user.click(link);
  const viewer = await screen.findByRole("region", { name: "lake.webm" });
  expect(await within(viewer).findByLabelText("lake.webm")).toBeTruthy();
  expect(openMedia).toHaveBeenCalledWith(
    { session: "a", path: "lake.webm" },
    "lake.webm",
    expect.any(String),
  );
  unmount();
  expect(close).toHaveBeenCalled();
});
test("an older computer keeps file links, chips and the binary file notice", async () => {
  const { openMedia, link, user } = await show([]);
  expect(screen.getByRole("group", { name: /lake.wav/ })).toBeTruthy();
  await user.click(link);
  await screen.findByText(/binary file/i);
  expect(openMedia).not.toHaveBeenCalled();
});

test("a draft can play and still remove a video after upload", async () => {
  const source = createAgentSource({ sessions: [session("a")], features: ["media"] });
  const close = vi.fn();
  const openMedia = vi.fn<SessionSource["openMedia"]>(async () =>
    ok({ url: "blob:draft", close, save: async () => true }),
  );
  vi.spyOn(source, "upload").mockResolvedValue(
    ok({ id: "upload", kind: "file", name: "draft.mp4", mediaType: null, size: 3 }),
  );
  const { user } = renderApp({ source: Object.assign(source, { openMedia }) });
  await openSession();
  const chooser = await screen.findByLabelText<HTMLInputElement>("Choose files or images");
  await user.upload(chooser, new File(["abc"], "draft.mp4", { type: "video/mp4" }));
  await screen.findByLabelText("draft.mp4");
  expect(openMedia).toHaveBeenCalledWith({ attachment: "upload" }, "draft.mp4", undefined);
  await user.click(screen.getByLabelText("Remove draft.mp4"));
  expect(close).toHaveBeenCalled();
});

test.each([
  "# [Lake](lake.webm)",
  "![lake.webm](sandbox:/mnt/lake.webm)",
  "| Lake |\n| --- |\n| [Film](lake.webm) |",
  "| [Lake](lake.webm) |\n| --- |\n| Film |",
])("plays a file in %s", async (message) => {
  await show(["media"], message);
  expect(await screen.findByLabelText("lake.webm")).toBeTruthy();
});

test.each([
  ["[![demo](lake.webm)](https://example.org/a)", "https://example.org/a"],
  ["[**run** ![demo](lake.webm)](docs/a.md)", "Open docs/a.md"],
])("the recording in %s opens separately from the surrounding link", async (message, title) => {
  const { link, user } = await show(["media"], message);
  expect(await screen.findByLabelText("lake.webm")).toBeTruthy();
  const outer = screen.getByTitle(title);
  expect(outer.textContent).toContain("demo");
  expect(outer.contains(link)).toBe(false);
  await user.click(link);
  expect(await screen.findByRole("region", { name: "lake.webm" })).toBeTruthy();
});

test("a WebM can play before its duration is known", async () => {
  const { user } = await show(["media"]);
  const clip = await screen.findByLabelText<HTMLVideoElement>("lake.webm");
  const play = vi.spyOn(clip, "play").mockResolvedValue();
  Object.defineProperty(clip, "duration", { value: Infinity, configurable: true });
  fireEvent.loadedMetadata(clip);
  expect(play).not.toHaveBeenCalled();
  await user.click(screen.getByLabelText("Play lake.webm"));
  expect(play).toHaveBeenCalledOnce();
  Object.defineProperty(clip, "duration", { value: 18 });
  fireEvent.durationChange(clip);
  expect(screen.getByText("0:00 / 0:18")).toBeTruthy();
});

test("a 20 MiB attachment is read one requested slice at a time", async () => {
  const source = createAgentSource({ sessions: [session("a")] });
  const upload = vi.spyOn(source, "upload");
  const { user } = renderApp({ source });
  await openSession();
  const file = new File([], "lake.mp4", { type: "video/mp4" });
  Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 });
  const whole = vi.spyOn(file, "arrayBuffer").mockRejectedValue(new Error());
  const slice = vi.spyOn(file, "slice").mockReturnValue(new Blob(["abc"]));
  await user.upload(await screen.findByLabelText("Choose files or images"), file);
  expect(whole).not.toHaveBeenCalled();
  expect(upload.mock.calls[0]![1]).toBe(file);
  expect(slice).toHaveBeenCalledWith(0, 12);
});

test("a failed player can fetch a remote copy, stop it and retry a changed file", async () => {
  const source = createAgentSource({
    features: ["media"],
    sessions: [session("a")],
    timelines: {
      a: [
        userItem(1, "Listen", {
          attachments: [{ id: "a1", name: "lake.wav", kind: "file", size: 42, mediaType: null }],
        }),
      ],
    },
  });
  const remote = {
    ...source.getConnection(),
    source: "server" as const,
    live: true,
    tooOld: false,
    machine: "River",
    state: connectedState(8, undefined, ["media"], "123456789abc"),
  };
  source.getConnection = () => remote;
  const { user } = renderApp({
    source: Object.assign(source, {
      openMedia: async () => ok({ url: "blob:lake", close: () => {}, save: async () => false }),
    }),
  });
  const pending = deferred<string>();
  let attempt = 0;
  const fileAction = vi.fn(
    async (
      action: unknown,
      _id: unknown,
      _file: unknown,
      _machine: unknown,
      _connection: unknown,
      progress: unknown,
    ) => {
      if (action === "stop") {
        pending.resolve("stopped");
        return;
      }
      attempt++;
      if (attempt === 1 && typeof progress === "function") {
        progress({ done: 21, total: 42 });
        return pending.promise;
      }
      return attempt === 2 ? "changed" : "done";
    },
  );
  const previous = startupDesktop.fileAction;
  startupDesktop.fileAction = fileAction;
  onTestFinished(() => {
    startupDesktop.fileAction = previous;
  });
  await openSession();
  fireEvent.error(await screen.findByLabelText("lake.wav"));
  const save = async () => {
    fireEvent.contextMenu(screen.getByText("This app cannot play this file."));
    expect(screen.queryByText("Open in editor")).toBeNull();
    await user.click(await screen.findByRole("menuitem", { name: "Save as…" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("From River");
    await user.click(screen.getByRole("button", { name: "Save as…" }));
  };
  await save();
  await screen.findByText("21 of 42 bytes");
  expect(fileAction).toHaveBeenCalledWith(
    "save",
    expect.any(String),
    expect.objectContaining({ source: { attachment: "a1" } }),
    "123456789abc",
    8,
    expect.any(Function),
  );
  await user.click(screen.getByText("Stop"));
  expect(fileAction).toHaveBeenCalledWith("stop", fileAction.mock.calls[0]![1]);
  await save();
  await screen.findByText(/The file changed/);
  await user.click(screen.getByText("Retry"));
  await screen.findByText("Saved lake.wav");
});
