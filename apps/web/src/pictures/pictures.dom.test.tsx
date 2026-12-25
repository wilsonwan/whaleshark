import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Attachment } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome, type SessionSource } from "../sessions";
import { createAgentSource, deferred, openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { session } from "../test/sessions";
import { agentItem, userItem } from "../test/timeline";
import { savePicture } from "./save";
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

test("the pictures of a message open over the window, one after the other", async () => {
  const { user, readPicture } = await open(
    [file("one"), file("notes", "file"), file("two")],
    async (_session, { id }) => ok(url(id)),
  );
  expect(screen.getByRole("group", { name: /^notes\.log/ })).toBeTruthy();
  const second = await pictureButton("two");
  expect(second.querySelector("img")!.getAttribute("src")).toBe(url("two"));
  expect(readPicture.mock.calls).toEqual([
    ["a", { kind: "sent", item: "i1", id: "one" }],
    ["a", { kind: "sent", item: "i1", id: "two" }],
  ]);
  await user.click(second);
  const shown = within(viewer()!);
  expect(shown.getByText("2 of 2")).toBeTruthy();
  expect(shown.getByRole("img", { name: "Picture, two.png" })).toBeTruthy();
  expect(shown.queryByRole("button", { name: /share/i })).toBeNull();
  await waitFor(() => expect(viewer()!.contains(document.activeElement)).toBe(true));
  await user.keyboard("{ArrowRight}{ArrowLeft}");
  expect(shown.getByText("1 of 2")).toBeTruthy();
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
  const { user, reply, item, readPicture } = await answer(
    "Before ![At dusk](<out/a b.png>) after\n\n- ![](night.webp)",
    async (_session, { id }) => ok(url(id)),
  );
  const dusk = await within(reply).findByRole("button", { name: "Open picture, At dusk" });
  expect(await within(reply).findByRole("button", { name: /night\.webp/ })).toBeTruthy();
  expect(reply.textContent).toContain("Before");
  expect(readPicture.mock.calls).toEqual([
    ["a", { kind: "reply", item, id: "out/a b.png" }],
    ["a", { kind: "reply", item, id: "night.webp" }],
  ]);
  await user.click(dusk);
  const shown = within(viewer()!);
  expect(shown.getByText("a b.png")).toBeTruthy();
  expect(shown.getByText("1 of 2")).toBeTruthy();
  await user.click(shown.getByRole("button", { name: "Next picture" }));
  expect(shown.getByText("night.webp")).toBeTruthy();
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

test("a picture the server does not give stays the line it was", async () => {
  await open([file("gone")], async () => failed("Unknown method", "unknown_method"));
  expect(await screen.findByRole("group", { name: /^gone\.png/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Open picture/ })).toBeNull();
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
  const all = ["a", "b", "c", "d"].map((id) => pictures.read(ref(id)));
  expect(pictures.read(ref("a"))).toBe(all[0]);
  expect(reads.map(({ id }) => id)).toEqual(["a", "b", "c"]);
  const large = "x".repeat(maxKeptLength / 2);
  reads[0]!.give(large);
  await all[0];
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

test("a saved picture keeps its name, type and bytes", async () => {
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
  savePicture("dusk.png", url("abc"));
  expect(saved[0]).toMatchObject({ name: "dusk.png", blob: { type: "image/png", size: 3 } });
});
