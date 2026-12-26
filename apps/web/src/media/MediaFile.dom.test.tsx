import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockFilesSource } from "../test/files";
import { ok, type SessionSource } from "../sessions";
import { createAgentSource, openSession } from "../test/agents";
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
    files: createMockFilesSource({ "lake.webm": { hidden: "binary", size: 5_000_000_000 } }),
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
  "| Lake |\n| --- |\n| [Film](lake.webm) |",
  "| [Lake](lake.webm) |\n| --- |\n| Film |",
])("plays a file in %s", async (message) => {
  await show(["media"], message);
  expect(await screen.findByLabelText("lake.webm")).toBeTruthy();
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
