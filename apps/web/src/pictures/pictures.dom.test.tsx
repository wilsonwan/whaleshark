import { startupDesktop } from "../desktop";
import { clipboardItems } from "../test/clipboard";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Attachment } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome, type SessionSource } from "../sessions";
import { createAgentSource, deferred, openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { session } from "../test/sessions";
import { agentItem, userItem } from "../test/timeline";
import { maxKeptLength, Pictures } from "./store";

const file = (id: string, kind: "image" | "file" = "image"): Attachment =>
  kind === "image"
    ? { id, name: `${id}.png`, kind, mediaType: "image/png", size: 3 }
    : { id, name: `${id}.log`, kind, mediaType: null, size: 3 };

const url = (id: string) => `data:image/png;base64,${btoa(id)}`;

async function open(files: Attachment[], read: SessionSource["readPicture"]) {
  const source = createAgentSource({
    sessions: [session("a")],
    timelines: { a: [userItem(1, "Look", { attachments: files })] },
  });
  const readPicture = vi.fn(read);
  const app = renderApp({ source: Object.assign(source, { readPicture }) });
  await openSession();
  await screen.findByText("Look");
  return { ...app, source, readPicture };
}

const pictureButton = (id: string) =>
  screen.findByRole("button", { name: `Open picture, ${id}.png` });
const viewer = () => screen.queryByRole("dialog");

test("a reply stays unread behind a full-screen picture", async () => {
  const { user, source } = await open([file("one")], async () => ok(url("one")));
  await user.click(await pictureButton("one"));
  const seen = vi.spyOn(source, "markSeen");
  act(() => source.put({ sessions: [session("a", { unread: true })] }));
  expect(seen).not.toHaveBeenCalled();
  await user.click(within(viewer()!).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(viewer()).toBeNull());
  await waitFor(() => expect(seen).toHaveBeenCalledWith("a"));
});

test("the pictures of a message open over the window, one after the other", async () => {
  const { user, readPicture } = await open(
    [file("one"), file("notes", "file"), file("two")],
    async (_session, { id }) => ok(url(id)),
  );
  expect(screen.getByRole("group", { name: /^notes\.log/ })).toBeTruthy();
  const { items, write } = clipboardItems();
  const second = await pictureButton("two");
  expect(second.querySelector("img")!.getAttribute("src")).toBe(url("two"));
  expect(readPicture.mock.calls).toEqual([
    ["a", { kind: "sent", item: "i1", id: "one" }, expect.any(Function)],
    ["a", { kind: "sent", item: "i1", id: "two" }, expect.any(Function)],
  ]);
  await user.click(second);
  const shown = within(viewer()!);
  expect(shown.getByText("2 of 2")).toBeTruthy();
  expect(shown.getByRole("img", { name: "Picture, two.png" })).toBeTruthy();
  expect(shown.queryByRole("button", { name: /share/i })).toBeNull();
  await waitFor(() => expect(viewer()!.contains(document.activeElement)).toBe(true));
  await user.keyboard("{ArrowRight}{ArrowLeft}");
  expect(shown.getByText("1 of 2")).toBeTruthy();
  await user.click(shown.getByRole("button", { name: "Copy picture" }));
  expect(write).toHaveBeenCalledOnce();
  expect(await (await items[0]!["image/png"]!).text()).toBe("one");
  expect(shown.getByRole("status").textContent).toBe("Copied picture");
  const picture = shown.getByRole("img", { name: "Picture, one.png" });
  await user.click(shown.getByRole("button", { name: "Zoom in" }));
  await user.keyboard("{ArrowRight}");
  expect(shown.getByText("1 of 2")).toBeTruthy();
  fireEvent.click(picture);
  expect(shown.getByRole("button", { name: "Zoom in" })).toBeTruthy();
  await user.click(shown.getByRole("button", { name: "Next picture" }));
  expect(shown.getByText("2 of 2")).toBeTruthy();
  expect(readPicture).toHaveBeenCalledTimes(2);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(viewer()).toBeNull());
});

async function answer(text: string, read: SessionSource["readPicture"], streaming = false) {
  const item = agentItem(1, text, { streaming });
  const source = createAgentSource({ sessions: [session("a")], timelines: { a: [item] } });
  const readPicture = vi.fn(read);
  const app = renderApp({ source: Object.assign(source, { readPicture }) });
  await openSession();
  const reply = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-item="${item.id}"]`);
    expect(found).not.toBeNull();
    return found!;
  });
  return { ...app, reply, item: item.id, readPicture };
}

test("the picture files of an answer show and open, by the address the answer gives", async () => {
  const ready = deferred<void>();
  const { user, reply, item, readPicture } = await answer(
    "Before ![At dusk](<out/a b.png>) after\n\n- ![](night.webp)",
    async (_session, { id }) => {
      await ready.promise;
      return ok(url(id));
    },
  );
  const { items, write } = clipboardItems();
  ready.resolve();
  const dusk = await within(reply).findByRole("button", { name: "Open picture, At dusk" });
  expect(await within(reply).findByRole("button", { name: /night\.webp/ })).toBeTruthy();
  expect(reply.textContent).toContain("Before");
  expect(readPicture.mock.calls).toEqual([
    ["a", { kind: "reply", item, id: "out/a b.png" }, expect.any(Function)],
    ["a", { kind: "reply", item, id: "night.webp" }, expect.any(Function)],
  ]);
  await user.click(within(reply).getAllByRole("button", { name: "Copy picture" })[0]!);
  expect(write).toHaveBeenCalledOnce();
  expect(await (await items[0]!["image/png"]!).text()).toBe("out/a b.png");
  await user.click(dusk);
  const shown = within(viewer()!);
  expect(shown.getByText("a b.png")).toBeTruthy();
  expect(shown.getByText("1 of 2")).toBeTruthy();
  await user.click(shown.getByRole("button", { name: "Next picture" }));
  expect(shown.getByText("night.webp")).toBeTruthy();
});

test("copies a JPEG at full size as a PNG", async () => {
  const read = deferred<Outcome<string>>();
  const { user, reply } = await answer("![Map](map.jpg)", () => read.promise);
  const { items, write } = clipboardItems();
  read.resolve(ok("data:image/jpeg;base64,AA=="));
  const image = { naturalWidth: 800, naturalHeight: 600, decode: async () => {} };
  vi.stubGlobal(
    "Image",
    class {
      constructor() {
        return image;
      }
    },
  );
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
  const png = new Blob(["pixels"], { type: "image/png" });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback,
    type,
  ) {
    expect([this.width, this.height, type]).toEqual([800, 600, "image/png"]);
    callback(png);
  });
  await user.click(await within(reply).findByRole("button", { name: "Copy picture" }));
  expect(write).toHaveBeenCalledOnce();
  expect(await items[0]!["image/png"]).toBe(png);
  expect(drawImage).toHaveBeenCalledWith(image, 0, 0);
});

test("a picture from the web and a file outside are never read", async () => {
  const { reply, readPicture } = await answer(
    "![Web](https://example.org/a.png) ![Above](../a.png)",
    async () => ok(url("x")),
  );
  expect(within(reply).getByRole("link", { name: "Web" })).toBeTruthy();
  expect(reply.textContent).toContain("Above");
  expect(reply.querySelector("img")).toBeNull();
  expect(readPicture).not.toHaveBeenCalled();
});

test("an SVG is only ever an image of its data, on white", async () => {
  const drawing = `data:image/svg+xml;base64,${btoa("<svg><script>steal()</script></svg>")}`;
  const { reply, user } = await answer("![Mug](public/mug.svg)", async () => ok(drawing));
  await user.click(await within(reply).findByRole("button", { name: "Open picture, Mug" }));
  for (const place of [reply, viewer()!]) {
    const image = place.querySelector("img")!;
    expect(image.src).toBe(drawing);
    expect(image.style.backgroundColor).toBe("white");
    expect(place.querySelector("script, iframe, object, embed")).toBeNull();
  }
});

test("an SVG that the browser cannot draw is its words", async () => {
  const { reply } = await answer("See ![the mug](mug.svg) here", async () =>
    ok("data:image/svg+xml;base64,AAAA"),
  );
  const button = await within(reply).findByRole("button", { name: "Open picture, the mug" });
  fireEvent.error(button.querySelector("img")!);
  expect(reply.textContent).toContain("See the mug here");
});

test("a picture of an answer that cannot be read is its words", async () => {
  const { reply } = await answer("See ![the map](gone.png) here", async () =>
    failed("This session has no such picture.", "not_found"),
  );
  await waitFor(() => expect(reply.textContent).toContain("See the map here"));
  expect(reply.querySelector("img, button[aria-label^='Open picture']")).toBeNull();
});

test("a picture waits until the answer is whole", async () => {
  const { reply, readPicture } = await answer("![Map](map.png)", async () => ok(url("x")), true);
  expect(within(reply).getByRole("img", { name: "Loading picture, Map" })).toBeTruthy();
  expect(readPicture).not.toHaveBeenCalled();
});

test("only a readable attachment offers picture copying when another read is unsupported", async () => {
  const read = deferred<Outcome<string>>();
  const { user } = await open([file("gone"), file("one")], async (_, { id }) =>
    id === "gone" ? failed("Unknown method", "unknown_method") : read.promise,
  );
  const { items, write } = clipboardItems();
  read.resolve(ok(url("one")));
  expect(await screen.findByRole("group", { name: /^gone\.png/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open picture, gone.png" })).toBeNull();
  const one = await pictureButton("one");
  const copy = screen.getByRole("button", { name: "Copy picture" });
  expect(one.parentElement!.contains(copy)).toBe(true);
  await user.click(copy);
  expect(write).toHaveBeenCalledOnce();
  expect(await (await items[0]!["image/png"]!).text()).toBe("one");
});

test("a small reply picture opens with its actions beside it", async () => {
  const read = deferred<Outcome<string>>();
  const { user, reply } = await answer("![Dot](dot.png)", () => read.promise);
  clipboardItems();
  read.resolve(ok(url("dot")));
  const open = await within(reply).findByRole("button", { name: "Open picture, Dot" });
  const image = open.querySelector("img")!;
  Object.defineProperties(image, { width: { value: 28 }, height: { value: 28 } });
  fireEvent.load(image);
  for (const name of ["Copy picture", "Save picture"]) {
    const action = within(reply).getByRole("button", { name });
    expect(action.parentElement!.classList.contains("absolute")).toBe(false);
  }
  await user.click(open);
  expect(within(viewer()!).getByRole("img", { name: "Picture, dot.png" })).toBeTruthy();
});

test("a visible picture that failed while connected returns after reconnecting", async () => {
  const observers = new Map<Element, () => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly notify;
      constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
        this.notify = notify;
      }
      observe(target: Element) {
        observers.set(target, () => this.notify([{ isIntersecting: target.isConnected }]));
      }
      disconnect() {}
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  const answers = [failed<string>("Picture unavailable."), ok(url("one"))];
  const { source, readPicture } = await open([file("one")], async () => answers.shift()!);
  const loading = screen.getByRole("img", { name: "Loading picture, one.png" });
  const check = observers.get(loading.parentElement!)!;
  await act(async () => check());
  expect(screen.getByRole("group", { name: /^one\.png/ })).toBeTruthy();
  act(check);
  act(() => source.disconnect());
  await act(async () => source.reconnect());
  expect(readPicture).toHaveBeenCalledTimes(2);
  expect(await pictureButton("one")).toBeTruthy();
});

test("a picture that a lost connection cut off is read again after it", async () => {
  const first = deferred<Outcome<string>>();
  const answers = [first.promise, Promise.resolve(ok(url("one")))];
  const { source, readPicture } = await open([file("one")], () => answers.shift()!);
  act(() => source.disconnect());
  await act(async () => first.resolve(failed("The connection was lost.")));
  expect(screen.getByRole("img", { name: "Loading picture, one.png" })).toBeTruthy();
  act(() => source.reconnect());
  expect(await pictureButton("one")).toBeTruthy();
  expect(readPicture).toHaveBeenCalledTimes(2);
});

test("three pictures are read at once, one read serves all who ask, and old ones make room", async () => {
  const reads: { id: string; give: (url: string) => void }[] = [];
  const pictures = new Pictures({
    readPicture: (_session, { id }) =>
      new Promise((resolve) => reads.push({ id, give: (value) => resolve(ok(value)) })),
  });
  const ref = (id: string) => ({ session: "s", kind: "sent" as const, item: "i", id });
  const request = (id: string) =>
    new Promise<Outcome<string>>((resolve) => pictures.read(ref(id), "preview", resolve));
  const all = ["a", "b", "c", "d", "a"].map(request);
  expect(reads.map(({ id }) => id)).toEqual(["a", "b", "c"]);
  const large = "x".repeat(maxKeptLength / 2);
  reads[0]!.give(large);
  expect(await all[0]).toEqual(await all[4]);
  await vi.waitFor(() => expect(reads).toHaveLength(4));
  for (const { give } of reads.slice(1)) give(large);
  await Promise.all(all);
  expect(["a", "b", "c", "d"].map((id) => pictures.kept(ref(id)) !== undefined)).toEqual([
    false,
    false,
    true,
    true,
  ]);
});

test("without picture clipboard support, Save picture downloads the original file", async () => {
  vi.stubGlobal("ClipboardItem", undefined);
  const { user, reply } = await answer("![Map](out/map.png)", async () => ok(url("map")));
  const save = await within(reply).findByRole("button", { name: "Save picture" });
  expect(within(reply).queryByRole("button", { name: "Copy picture" })).toBeNull();
  const saved: { name: string; blob: Blob }[] = [];
  let made: Blob;
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: (blob: Blob) => ((made = blob), "blob:x"),
      revokeObjectURL: () => {},
    }),
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ name: this.download, blob: made });
  });
  onTestFinished(() => click.mockRestore());
  await user.click(save);
  expect(saved[0]).toMatchObject({ name: "map.png", blob: { type: "image/png", size: 3 } });
  expect(await saved[0]!.blob.text()).toBe("map");
});

test("an earlier ZIP chip saves its original bytes by ID and offers its filename", async () => {
  const source = createAgentSource({
    features: ["media"],
    sessions: [session("a")],
    timelines: {
      a: [
        userItem(1, "Read", { attachments: [{ ...file("archive", "file"), name: "lake.zip" }] }),
        agentItem(2, "Done"),
        userItem(3, "Next"),
      ],
    },
  });
  const read = vi.fn<SessionSource["readMedia"]>(async () =>
    ok({ size: 3, version: "v", bytes: new Uint8Array([0, 255, 1]) }),
  );
  const { user } = renderApp({ source: Object.assign(source, { readMedia: read }) });
  await openSession();
  const chip = await screen.findByRole("group", { name: /lake.zip/ });
  let download = "";
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    download = this.download;
  });
  const blob = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:zip");
  fireEvent.contextMenu(chip);
  expect(screen.queryByText("Copy path")).toBeNull();
  await user.click(await screen.findByText("Copy filename"));
  expect(await navigator.clipboard.readText()).toBe("lake.zip");
  expect(read).not.toHaveBeenCalled();
  fireEvent.contextMenu(chip);
  await user.click(await screen.findByText("Save as…"));
  await screen.findByText("Download started for lake.zip");
  expect(read.mock.calls[0]![0]).toEqual({ attachment: "archive" });
  expect(download).toBe("lake.zip");
  expect(new Uint8Array(await (blob.mock.calls[0]![0] as Blob).arrayBuffer())).toEqual(
    new Uint8Array([0, 255, 1]),
  );
});

test("a web image address copies without requesting the picture", async () => {
  const address = "https://example.org/lake.png?size=2";
  const { reply, user, readPicture } = await answer("![Lake](" + address + ")", async () =>
    ok(url("x")),
  );
  const fetch = vi.spyOn(globalThis, "fetch");
  const link = within(reply).getByRole("link", { name: "Lake" });
  fireEvent.contextMenu(link);
  await user.click(await screen.findByRole("menuitem", { name: "Copy web address" }));
  expect(await navigator.clipboard.readText()).toBe(address);
  expect(fetch).not.toHaveBeenCalled();
  expect(readPicture).not.toHaveBeenCalled();
});

test("copy file uses the original GIF attachment while copy picture writes pixels", async () => {
  const source = createAgentSource({
    features: ["media"],
    sessions: [session("a")],
    timelines: {
      a: [
        userItem(1, "Look", {
          attachments: [{ ...file("animation"), name: "lake.gif", mediaType: "image/gif" }],
        }),
      ],
    },
  });
  const { user } = renderApp({
    source: Object.assign(source, { readPicture: async () => ok(url("pixels")) }),
  });
  const fileAction = vi.fn(async () => "done");
  const previous = startupDesktop.fileAction;
  startupDesktop.fileAction = fileAction;
  onTestFinished(() => {
    startupDesktop.fileAction = previous;
  });
  const { write } = clipboardItems();
  await openSession();
  const picture = await screen.findByRole("button", { name: "Open picture, lake.gif" });
  await user.click(screen.getByRole("button", { name: "Copy picture" }));
  expect(write).toHaveBeenCalledOnce();
  fireEvent.contextMenu(picture);
  await user.click(await screen.findByText("Copy file"));
  await screen.findByText("Copied lake.gif");
  expect(fileAction).toHaveBeenCalledWith(
    "copy",
    expect.any(String),
    { name: "lake.gif", source: { attachment: "animation" } },
    "local",
    1,
    expect.any(Function),
  );
  expect(write).toHaveBeenCalledOnce();
});

test("the actions button on an earlier recording saves the sent WAV", async () => {
  const recording: Attachment = {
    id: "old-voice",
    name: "note.wav",
    mediaType: "audio/wav",
    kind: "audio",
    durationMs: 500,
    size: 64,
  };
  const source = createAgentSource({
    features: ["media", "audio-attachments"],
    sessions: [session("a")],
    timelines: {
      a: [userItem(1, "My note", { attachments: [recording] }), agentItem(2, "Heard it.")],
    },
  });
  const { user } = renderApp({ source });
  const previous = startupDesktop.fileAction;
  const save = vi.fn(async () => "done");
  startupDesktop.fileAction = save;
  onTestFinished(() => {
    startupDesktop.fileAction = previous;
  });
  await openSession();
  await user.click(await screen.findByRole("button", { name: "File actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Save as…" }));
  await screen.findByText("Saved note.wav");
  expect(save).toHaveBeenCalledWith(
    "save",
    expect.any(String),
    { source: { attachment: "old-voice" }, name: "note.wav" },
    "local",
    1,
    expect.any(Function),
  );
});
