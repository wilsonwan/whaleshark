import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { openSessionAt, type SessionSource } from "../sessions";
import { deferred, openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { createMockSource, type ItemDraft, project, session, T0 } from "../test/sessions";
import { pageSize } from "../test/timeline";
import { sessionDraft } from "./drafts";
import { broughtBackText, earlierFailedText, emptyAgainText, mostPages } from "./earlier-messages";

beforeEach(useFastClock);

const picture = {
  id: "0123456789abcdef0123456789abcdef",
  kind: "image",
  name: "map.png",
  size: 3,
  mediaType: "image/png",
} as const;

let ids = 0;
const mine = (text: string, fields: object = {}) =>
  ({ id: `m${++ids}`, kind: "user", time: T0, text, ...fields }) as ItemDraft;
const reply = (text = "Done"): ItemDraft => ({
  id: `m${++ids}`,
  kind: "agent",
  time: T0,
  author: "Sample agent",
  model: null,
  text,
  streaming: false,
});
const replies = (count: number) => Array.from({ length: count }, () => reply());

const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const press = (key: "ArrowUp" | "ArrowDown", more: object = {}) =>
  fireEvent.keyDown(box(), { key, ...more });
const up = (more?: object) => press("ArrowUp", more);
const down = (more?: object) => press("ArrowDown", more);
const conversation = () => screen.getByRole("region", { name: "Conversation" });

async function open(timeline: ItemDraft[], fields: Parameters<typeof session>[1] = {}) {
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [session("a", fields), session("b")],
      timelines: { a: timeline },
    },
    { agent: { reply: () => [], followUp: () => [] } },
  );
  const app = renderApp({ source, width: 700 });
  await openSession();
  await waitFor(() => expect(conversation().textContent).toContain("Done"));
  act(() => box().focus());
  return { ...app, source, draft: sessionDraft(source, "a") };
}

const three = () => [mine("First"), reply(), mine("Second"), reply(), mine("Third"), reply()];

test("the keys go through the messages, and one that is sent again is a new message", async () => {
  const { user, source, draft } = await open(three());
  const send = vi.spyOn(source, "send");
  expect(up()).toBe(false);
  expect(box().value).toBe("Third");
  expect(box().selectionStart).toBe(5);
  expect(screen.getByText(broughtBackText)).toBeTruthy();
  const said = screen.getByText(broughtBackText);
  up();
  expect(box().value).toBe("Second");
  expect(screen.getByText(broughtBackText)).not.toBe(said);
  down();
  expect(box().value).toBe("Third");
  down();
  expect(box().value).toBe("");
  expect(screen.getByText(emptyAgainText)).toBeTruthy();
  expect(down()).toBe(true);
  for (const _ of three()) up();
  expect(box().value).toBe("First");
  up();
  expect(box().value).toBe("First");
  expect(draft.read().replaces).toBeUndefined();
  expect(draft.read().restored).toBeUndefined();
  expect(screen.queryByText(/takes the place|Editing/)).toBeNull();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(send.mock.calls[0]!.slice(0, 2)).toEqual(["a", "First"]);
  expect(send.mock.calls[0]![6]).toBeUndefined();
  await waitFor(() =>
    expect(
      within(conversation())
        .getAllByRole("article", { name: "You" })
        .map((article) => article.textContent?.match(/First|Second|Third/)?.[0]),
    ).toEqual(["First", "Second", "Third", "First"]),
  );
  up();
  expect(box().value).toBe("First");
  up();
  expect(box().value).toBe("Third");
});

test("the files come back as those that were sent before", async () => {
  const { user, source, draft } = await open([
    mine("", { attachments: [picture] }),
    mine("Look at this", { attachments: [picture] }),
    reply(),
  ]);
  const upload = vi.spyOn(source, "upload");
  const send = vi.spyOn(source, "send");
  up();
  expect(box().value).toBe("Look at this");
  expect(draft.read().chips).toMatchObject([{ state: "ready", again: true, file: picture }]);
  up();
  expect(box().value).toBe("");
  expect(draft.read().chips).toMatchObject([{ again: true, file: picture }]);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(send.mock.calls[0]!.slice(1, 5)).toEqual(["", "start", [picture.id], true]);
  expect(upload).not.toHaveBeenCalled();
});

test("nothing that was changed is replaced", async () => {
  const { user, draft } = await open(three());
  up();
  await user.keyboard("!");
  expect(up()).toBe(true);
  expect(down()).toBe(true);
  expect(box().value).toBe("Third!");
  await user.keyboard("{Backspace}");
  expect(up()).toBe(true);
  expect(box().value).toBe("Third");

  await user.clear(box());
  up();
  act(() => box().setSelectionRange(2, 2));
  expect(up()).toBe(true);
  expect(box().value).toBe("Third");
  act(() => box().setSelectionRange(5, 5));
  up();
  expect(box().value).toBe("Second");

  act(() => draft.update({ chips: [{ state: "ready", file: picture }] }));
  expect(down()).toBe(true);
  expect(box().value).toBe("Second");
});

test("the keys only move the caret while anything else is going on", async () => {
  const { user, draft } = await open(three());
  const still = (message = "") => {
    expect(up()).toBe(true);
    expect(box().value).toBe(message);
  };
  for (const more of [
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { isComposing: true },
    { keyCode: 229 },
    { repeat: true },
  ]) {
    expect(up(more)).toBe(true);
    expect(box().value).toBe("");
  }
  await user.keyboard("Text");
  still("Text");
  await user.clear(box());
  for (const [busy, free] of [
    [{ chips: [{ state: "ready", file: picture }] }, { chips: [] }],
    [{ excerpts: [{ kind: "cited", source: "the answer", text: "Words" }] }, { excerpts: [] }],
    [{ replaces: { item: "m1", text: "" } }, { replaces: undefined }],
    [{ taking: "edit" }, { taking: null }],
    [
      { dictation: { kind: "recording", since: T0, stop: () => {}, cancel: () => {} } },
      { dictation: undefined },
    ],
  ] as [Parameters<typeof draft.update>[0], Parameters<typeof draft.update>[0]][]) {
    act(() => draft.update(busy));
    still();
    act(() => draft.update(free));
  }
  up();
  expect(box().value).toBe("Third");
  expect(up({ repeat: true })).toBe(false);
  expect(down({ repeat: true })).toBe(false);
  expect(box().value).toBe("Third");
});

test("an open list keeps the keys, and a message that comes back opens none", async () => {
  const { user } = await open([mine("See @docs and /plan"), reply()]);
  await user.keyboard("Read @do");
  await screen.findByRole("listbox", { name: "Files" });
  up();
  expect(box().value).toBe("Read @do");
  await user.keyboard("{Escape}");
  await user.clear(box());
  await user.keyboard("Read @do{Escape}");
  await user.clear(box());
  up();
  expect(box().value).toBe("See @docs and /plan");
  await act(async () => vi.advanceTimersByTime(1000));
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("only what the person wrote comes back", async () => {
  await open([
    mine("Mine"),
    mine("By the clock", { automatic: "schedule" }),
    mine("From another session", { from: { session: "b" } }),
    reply(),
  ]);
  up();
  expect(box().value).toBe("Mine");
  up();
  expect(box().value).toBe("Mine");
});

test("Alt+Up still edits the newest waiting message", async () => {
  const { source } = await open(three(), { state: "working" });
  await act(async () => {
    await source.send("a", "Waiting", "queue");
  });
  await screen.findByRole("list", { name: "Queued messages" });
  up({ altKey: true });
  await screen.findByRole("textbox", { name: "Edit the waiting message" });
  expect(box().value).toBe("");
});

const time = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

/** The calls for a page, once what else reads the conversation is done with it. */
async function reads(source: SessionSource) {
  await time(20_000);
  return vi.spyOn(source, "fetchTimeline");
}

test("earlier pages are read in the background until one has a message", async () => {
  const { source } = await open([mine("Long ago"), ...replies(pageSize * 3)]);
  const read = await reads(source);
  const rows = conversation().textContent;
  up();
  up();
  expect(read).toHaveBeenCalledOnce();
  expect(box().value).toBe("");
  await waitFor(() => expect(box().value).toBe("Long ago"));
  expect(box().selectionStart).toBe(8);
  expect(conversation().textContent).toBe(rows);
  const { length } = read.mock.calls;
  down();
  up();
  expect(box().value).toBe("Long ago");
  expect(read).toHaveBeenCalledTimes(length);
});

test("one press reads ten pages, and the next one goes on from there", async () => {
  const { source } = await open([mine("Long ago"), ...replies(pageSize * (mostPages + 2))]);
  const read = await reads(source);
  up();
  await time(20_000);
  expect(read).toHaveBeenCalledTimes(mostPages);
  expect(box().value).toBe("");
  up();
  await waitFor(() => expect(box().value).toBe("Long ago"));
  expect(new Set(read.mock.calls.map(([, before]) => before)).size).toBe(read.mock.calls.length);
});

test("what is typed meanwhile stays, and one search runs at a time", async () => {
  const { user, source } = await open([mine("Long ago"), ...replies(pageSize * 2)]);
  const page = deferred<Awaited<ReturnType<SessionSource["fetchTimeline"]>>>();
  const read = await reads(source);
  read.mockImplementationOnce(() => page.promise);
  up();
  await user.keyboard("New words");
  await act(async () => page.resolve({ items: [], hasOlder: false }));
  await time(2000);
  expect(box().value).toBe("New words");
  expect(read).toHaveBeenCalledOnce();
  await user.clear(box());
  up();
  await waitFor(() => expect(box().value).toBe("Long ago"));
});

test("an answer after leaving the session goes nowhere", async () => {
  const { source, draft } = await open([mine("Long ago"), ...replies(pageSize * 2)]);
  up();
  await openSession("b");
  act(() => box().focus());
  await time(2000);
  expect(box().value).toBe("");
  expect(draft.read().text).toBe("");
  expect(sessionDraft(source, "b").read().text).toBe("");
});

test("a page that does not arrive leaves one line, and the key tries again", async () => {
  const { source } = await open([mine("Long ago"), ...replies(pageSize * 2)]);
  (await reads(source)).mockRejectedValueOnce(new Error("lost"));
  up();
  expect(await screen.findByText(earlierFailedText)).toBeTruthy();
  expect(box().value).toBe("");
  up();
  expect(screen.queryByText(earlierFailedText)).toBeNull();
  await waitFor(() => expect(box().value).toBe("Long ago"));
});

test("an old place on the screen does not hide the newest messages", async () => {
  const { source } = await open([
    mine("Old"),
    ...replies(pageSize * 3),
    mine("Before the newest page"),
    ...replies(pageSize),
    mine("Newest"),
    reply(),
  ]);
  act(() => openSessionAt(source, session("a"), 2));
  await waitFor(() => expect(within(conversation()).getByText("Old")).toBeTruthy());
  act(() => box().focus());
  up();
  expect(box().value).toBe("Newest");
  up();
  await waitFor(() => expect(box().value).toBe("Before the newest page"));
  down();
  expect(box().value).toBe("Newest");
});

test("it works in an archived session and without a connection", async () => {
  const { source } = await open(three());
  act(() => source.put({ sessions: [session("a", { archivedAt: T0 }), session("b")] }));
  (await reads(source)).mockRejectedValue(new Error("offline"));
  up();
  up();
  up();
  expect(box().value).toBe("First");
});
