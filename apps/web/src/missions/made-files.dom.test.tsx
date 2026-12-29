import { act, screen, waitFor, within } from "@testing-library/react";
import { errorCode, type NewsFile } from "@whaleshark/protocol";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { failed, type MockFile, ok, type Outcome, type SessionSource } from "../sessions";
import { createAgentSource } from "../test/agents";
import { createMockSource, currentView, getHistory, renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { type ItemDraft, minute } from "../test/sessions";

beforeEach(useFastClock);

const idOf = (name: string) => name.padEnd(22, "_");
const turn = { model: null, effort: null };
const cups: NewsFile = {
  thread: idOf("laptop"),
  session: "laptop",
  path: "site/cups.html",
  change: "added",
  size: 312,
  mediaType: "text/html",
};
const strings: NewsFile = {
  ...cups,
  thread: idOf("invite"),
  session: "invite",
  path: "strings.txt",
  change: "modified",
  size: 1536,
  mediaType: "text/plain",
};
const titles = { [cups.thread]: "Make cups.html", [strings.thread]: "Write strings" };

let count = 0;
const draft = (fields: object) =>
  ({ id: `x${++count}`, time: Date.now() - 5 * minute, ...fields }) as ItemDraft & { id: string };
const says = (text: string) =>
  draft({ kind: "agent", author: "Sample agent", model: null, text, streaming: false });
const news = (files: NewsFile[] | undefined, moreFiles?: number) =>
  draft({
    kind: "user",
    text: "News",
    turn,
    automatic: "mission",
    news: {
      reported: 1,
      merged: 0,
      decided: 0,
      threads: Object.entries(titles).map(([id, title]) => ({ id, session: null, title })),
      ...(files && { files }),
      ...(moreFiles && { moreFiles }),
    },
  });

type Read = SessionSource["readMedia"];
/** Reads made-up files, by their session and path. */
const reader =
  (files: Record<string, string>): Read =>
  async (source, { offset, length }) => {
    const text = "session" in source ? files[`${source.session}/${source.path}`] : undefined;
    if (text === undefined) return failed("This file does not exist.", errorCode.notFound);
    const bytes = new TextEncoder().encode(text);
    return ok({ version: "1", size: bytes.length, bytes: bytes.slice(offset, offset + length) });
  };

async function open(items: ItemDraft[], files: Record<string, string> = {}, kept: MockFile[] = []) {
  const { sample, mission } = friends();
  mission.library = kept;
  const { getConnection, subscribeConnection, disconnect, reconnect } = createAgentSource({
    sessions: [],
  });
  const read = vi.fn<Read>(reader(files));
  const source = {
    ...createMockSource(
      { ...sample, timelines: { ...sample.timelines, chat: items } },
      { missions: [mission] },
    ),
    getConnection,
    subscribeConnection,
    readMedia: read,
  };
  const { user } = renderApp({ source });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await screen.findByText("Both are there.");
  return { read, disconnect, reconnect, user };
}

const group = () => screen.getByRole("group", { name: "Files from this result" });
const cards = () => within(group()).getAllByRole("button");
const card = (name: RegExp) => within(group()).getByRole("button", { name });
const names = () => cards().map((button) => button.getAttribute("aria-label"));

test("a card says what the file is and whose it is", async () => {
  await open([news([cups, strings]), says("Both are there.")]);
  expect(names()).toEqual([
    expect.stringMatching(/^Open cups\.html, web page, 312 bytes, from /),
    expect.stringMatching(/^Open strings\.txt, changed, text, 1\.5 KiB, from /),
  ]);
  expect(cards()[0]!.textContent).toMatch(/^cups\.htmlWeb page · 312 bytes · ./);
  expect(cards()[1]!.textContent).toMatch(/^strings\.txtChanged · Text · 1\.5 KiB · ./);
});

test("files of one thread do not show its name, and hidden characters are marked", async () => {
  await open([news([{ ...cups, path: "a\u202Egnp.html" }]), says("Both are there.")]);
  expect(names()[0]).toMatch(/^Open a\[U\+202E\]gnp\.html, web page/);
  expect(cards()[0]!.textContent).toMatch(/Web page · 312 bytes$/);
  expect(cards()[0]!.querySelector("[data-hidden-character]")).toBeTruthy();
});

test("four cards show, and a button opens the others", async () => {
  const files = Array.from({ length: 7 }, (_, at) => ({ ...cups, path: `page-${at}.html` }));
  const { user } = await open([news(files, 6), says("Both are there.")]);
  expect(cards()).toHaveLength(4);
  await user.click(screen.getByRole("button", { name: "Show 9 more files" }));
  expect(cards()).toHaveLength(7);
  expect(screen.getByText("6 more files were changed. They are in the threads.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Show fewer files" }));
  expect(cards()).toHaveLength(4);
  expect(screen.queryByText(/They are in the threads/)).toBeNull();
});

test("four files need no button", async () => {
  const files = Array.from({ length: 4 }, (_, at) => ({ ...cups, path: `page-${at}.html` }));
  await open([news(files), says("Both are there.")]);
  expect(cards()).toHaveLength(4);
  expect(screen.queryByRole("button", { name: /more file|fewer files/ })).toBeNull();
});

test("a press shows the present file, and closing leads back to the card", async () => {
  const { user, read } = await open([news([cups, strings]), says("Both are there.")], {
    "invite/strings.txt": "Violins have four strings.\n",
  });
  await user.click(card(/^Open strings/));
  const look = within(await screen.findByRole("dialog", { name: "strings.txt" }));
  expect(await look.findByText("Violins have four strings.")).toBeTruthy();
  expect(look.getByText("27 bytes")).toBeTruthy();
  expect(look.getByRole("button", { name: "Copy the text" })).toBeTruthy();
  expect(look.getByRole("button", { name: "Download" })).toBeTruthy();
  expect(read.mock.calls[0]).toEqual([
    { session: "invite", path: "strings.txt" },
    { offset: 0, length: 1 },
  ]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(card(/^Open strings/)));
});

test("the keyboard opens a card, and the button in the bar opens the thread", async () => {
  const { user } = await open([news([cups]), says("Both are there.")], {
    "laptop/site/cups.html": "<h1>Cups</h1>",
  });
  card(/^Open cups/).focus();
  await user.keyboard("{Enter}");
  const look = within(await screen.findByRole("dialog", { name: "cups.html" }));
  await look.findByRole("button", { name: "Copy the text" });
  await user.click(look.getByRole("button", { name: "Open the thread" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(currentView(getHistory())).toMatchObject({ kind: "mission", thread: cups.thread }),
  );
  expect(document.activeElement).not.toBe(card(/^Open cups/));
});

describe("in the chat beside a file of the project", () => {
  const openBoth = async () => {
    localStorage.setItem(
      "whaleshark.project-panes",
      JSON.stringify({ [`local/${missionId}`]: { tab: "context", added: [], open: true } }),
    );
    const { user } = await open(
      [news([strings]), says("Both are there.")],
      { "invite/strings.txt": "Four strings" },
      [{ path: "plan.txt", content: "First the hub", session: "chat" }],
    );
    await user.click(await screen.findByRole("button", { name: /^plan\.txt, / }));
    const beside = await screen.findByRole("dialog", { name: "plan.txt" });
    await user.click(await within(beside).findByRole("button", { name: /^Open strings/ }));
    const look = await screen.findByRole("dialog", { name: "strings.txt" });
    await within(look).findByText("Four strings");
    return { user, beside, look };
  };

  test("a file opens over both, and Escape closes only that", async () => {
    const { user, beside } = await openBoth();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "strings.txt" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "plan.txt" })).toBe(beside);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(beside).getByRole("button", { name: /^Open strings/ }),
      ),
    );
  });

  test("the way to the thread closes both", async () => {
    const { user, look } = await openBoth();
    await user.click(within(look).getByRole("button", { name: "Open the thread" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(currentView(getHistory())).toMatchObject({ thread: strings.thread });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Reply in the thread")),
    );
  });
});

test("a large picture is not read", async () => {
  const picture = { ...cups, path: "large.png", mediaType: "image/png" };
  const { user, read } = await open([news([picture]), says("Both are there.")]);
  read.mockResolvedValue(
    ok({ version: "1", size: 21 * 1024 * 1024, bytes: new Uint8Array(1) }) as Awaited<
      ReturnType<Read>
    >,
  );
  await user.click(card(/^Open large/));
  expect(await screen.findByText("It cannot be shown here.")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Download" })).toHaveLength(2);
  expect(read).toHaveBeenCalledTimes(1);
});

test.each([errorCode.notFound, errorCode.worktreeMissing, errorCode.worktreeRemoved])(
  "a file that is gone (%s) leads to its thread, and the card stays",
  async (code) => {
    const { user, read } = await open([news([cups]), says("Both are there.")]);
    read.mockResolvedValue(failed("Whatever the server says.", code));
    await user.click(card(/^Open cups/));
    const look = within(await screen.findByRole("dialog", { name: "cups.html" }));
    expect((await look.findByRole("alert")).textContent).toBe("This file is not there any more.");
    expect(look.queryByRole("button", { name: "Try again" })).toBeNull();
    const [, inPage] = look.getAllByRole("button", { name: "Open the thread" });
    await user.click(inPage!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(currentView(getHistory())).toMatchObject({ thread: cups.thread }));
    expect(card(/^Open cups/)).toBeTruthy();
  },
);

test("a file that changed while it was read is read anew", async () => {
  const { user, read } = await open([news([strings]), says("Both are there.")]);
  const now = reader({ "invite/strings.txt": "New words" });
  read
    .mockResolvedValueOnce(
      ok({ version: "0", size: 5, bytes: new Uint8Array(1) }) as Outcome<never>,
    )
    .mockResolvedValueOnce(failed("This file changed on disk.", errorCode.changed));
  await user.click(card(/^Open strings/));
  expect((await screen.findByRole("alert")).textContent).toBe("This file changed on disk.");
  read.mockImplementation(now);
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("New words")).toBeTruthy();
  expect(read.mock.lastCall![1]).toMatchObject({ version: "1" });
});

test("without a connection it says so, and reads once that is back", async () => {
  const { user, disconnect, reconnect } = await open([news([strings]), says("Both are there.")], {
    "invite/strings.txt": "Four strings",
  });
  act(disconnect);
  await user.click(card(/^Open strings/));
  expect(await screen.findByText("Disconnected.")).toBeTruthy();
  act(reconnect);
  expect(await screen.findByText("Four strings")).toBeTruthy();
});

test("news of a server that names no files shows no cards", async () => {
  await open([news(undefined), says("Both are there.")]);
  expect(screen.queryByRole("group", { name: "Files from this result" })).toBeNull();
});
