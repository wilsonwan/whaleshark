import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  messageKeysFeature,
  projectRelocationFeature,
  quotePlacesFeature,
  sessionFolderRecoveryFeature,
} from "@whaleshark/protocol";
import { sessionDraft, uploaded } from "../composer";
import { createAgentSource, deferred, openSession } from "../test/agents";
import { renderApp } from "../test/app";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { restoreRealTimers } from "../test/timers";
import { SourceProvider, failed, ok, type Outcome } from "../sessions";
import { createMockSource, project, session } from "../test/sessions";
import { userItem, agentItem, turnEndItem } from "../test/timeline";
import { FailedEnd, LimitEnd } from "./FailedEnd";
import { sendAgain, SendAgainProvider, type SendAgain } from "./send-again";

const why = "The agent stopped: its service is too busy right now.";
const raw = "529 overloaded_error";
const now = new Date(2026, 2, 18, 12, 0).getTime();
const hour = 3_600_000;
const buttons = () => screen.queryAllByRole("button").map((button) => button.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now });
});
afterEach(() => {
  restoreRealTimers();
});

function show(end: React.ReactNode, again: Partial<SendAgain> = {}, missing = false) {
  const send = vi.fn<SendAgain["send"]>(async () => null);
  const source = createMockSource({ projects: [], sessions: [] });
  vi.spyOn(source, "projectMissing").mockResolvedValue({ ok: true, value: missing });
  render(
    <SourceProvider source={source}>
      <SendAgainProvider value={{ end: "e", project: "p", send, ...again }}>
        {end}
      </SendAgainProvider>
    </SourceProvider>,
  );
  return { send, user: userEvent.setup() };
}

test("a failed turn says why, carries on with one button and keeps the raw error closed", async () => {
  const { send, user } = show(<FailedEnd id="e" error={raw} why={why} />);
  expect(screen.getByText(why)).toBeTruthy();
  expect(screen.queryByText(raw)).toBeNull();
  expect(buttons()).toEqual(["Details", "Try again"]);
  await user.click(screen.getByRole("button", { name: "Details" }));
  expect(screen.getByText(raw)).toBeTruthy();
  send.mockResolvedValueOnce("The session is busy");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.getByRole("alert").textContent).toBe("The session is busy");
});

test("a failure that nothing explains still reads as a sentence", () => {
  show(<FailedEnd id="e" error={raw} />);
  expect(screen.getByText("The agent stopped because of an error.")).toBeTruthy();
});

test("a reason that is all the agent said has no details", () => {
  show(<FailedEnd id="e" error={why.slice(0, -1)} why={why} />);
  expect(buttons()).toEqual(["Try again"]);
});

test("an end that the conversation went on from only says why", () => {
  show(<FailedEnd id="earlier" error={raw} why={why} />);
  expect(buttons()).toEqual(["Details"]);
});

test("a usage limit says when it ends and offers to go on then", async () => {
  const goOn = vi.fn(async () => null);
  const { user } = show(<LimitEnd id="e" error={raw} resetsAt={now + hour} />, { goOn });
  expect(screen.getByText("The usage limit is reached. It ends at 13:00, in 1h.")).toBeTruthy();
  expect(buttons()).toEqual(["Details", "Try again", "Go on then"]);
  await user.click(screen.getByRole("button", { name: "Go on then" }));
  expect(goOn).toHaveBeenCalledWith(true);
});

test("a subagent can retry but cannot go on when the limit ends", () => {
  const child = {
    id: "child",
    parent: "top",
    project: "p",
    archivedAt: null,
    state: "error" as const,
  };
  const limit = { resetsAt: now + hour };
  const again = sendAgain(
    { send: vi.fn(), goOn: vi.fn() },
    child,
    [
      userItem(1),
      {
        id: "e",
        kind: "turn-end",
        seq: 2,
        rev: 2,
        time: now,
        outcome: "failed",
        error: raw,
        limit,
      },
    ],
    true,
  );
  expect(again).toBeTruthy();
  show(<LimitEnd id="e" error={raw} resetsAt={limit.resetsAt} />, again ?? {});
  expect(buttons()).toEqual(["Details", "Try again"]);
});

test("going on after the limit can be taken back", async () => {
  const goOn = vi.fn(async () => null);
  const end = <LimitEnd id="e" error={raw} resetsAt={now + hour} />;
  const { user } = show(end, { goOn, scheduled: true });
  expect(screen.getByText(/in 1h. This session goes on by itself then.$/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(goOn).toHaveBeenCalledWith(false);
});

test("Undo stays available after reset while the session is still scheduled", async () => {
  const goOn = vi.fn(async () => null);
  const end = <LimitEnd id="e" error={raw} resetsAt={now - 20_000} />;
  const { user } = show(end, { goOn, scheduled: true });
  expect(screen.getByText(/has ended. This session will go on by itself.$/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(goOn).toHaveBeenCalledWith(false);
});

test.each([
  ["a server that cannot go on by itself", now + hour, {}, /It ends at 13:00/],
  ["an unknown end", null, { goOn: vi.fn() }, /did not say when it ends/],
  ["a limit that has ended", now, { goOn: vi.fn() }, /has ended/],
])("%s leaves only Try again", (_, resetsAt, again, words) => {
  show(<LimitEnd id="e" error={raw} resetsAt={resetsAt} />, again);
  expect(screen.getByText(words)).toBeTruthy();
  expect(buttons()).toEqual(["Details", "Try again"]);
});

test("a failed session offers a new place only when its computer reports the folder gone", async () => {
  show(<FailedEnd id="e" error={raw} />, {}, true);
  expect(await screen.findByRole("button", { name: "Choose another place" })).toBeTruthy();
});

const path = "/home/ada/" + "long-folder-name".repeat(14);
const file = {
  id: "picture",
  name: "plan.png",
  size: 12,
  kind: "image",
  mediaType: "image/png",
} as const;
const quotes = [{ item: "i1", seq: 1, start: 0, end: 6 }];
const message = "> Idea\n\nDraw it";
const place = "Choose another place";
const empty = "Continue in an empty folder";
const check = "Check again";
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const button = (name: string) => screen.getByRole("button", { name });
const card = () => screen.getByRole("region", { name: "Missing folder" });
const clicked = (name: string) => fireEvent.click(button(name));

async function conversation(kind: "turn" | "draft" | "worked" | "ordinary" = "turn") {
  const first = session("a", {
    state: kind === "draft" ? "idle" : "error",
  });
  const features = [
    projectRelocationFeature,
    quotePlacesFeature,
    messageKeysFeature,
    sessionFolderRecoveryFeature,
  ];
  const source = createAgentSource({
    sessions: [first, session("b", { state: "error" })],
    features,
    timelines: {
      a: [
        agentItem(1, "Idea"),
        ...(kind === "draft"
          ? []
          : [
              userItem(2, message, { attachments: [file], quotes }),
              ...(kind === "worked" ? [agentItem(3, "I drew the first line.")] : []),
              turnEndItem(4, "failed"),
            ]),
      ],
      b: [userItem(1), turnEndItem(2, "failed")],
    },
  });
  source.put({ projects: [project("p1", "Sketches", path)] });
  const missing = vi.spyOn(source, "projectMissing").mockResolvedValue(ok(kind !== "ordinary"));
  const { user } = renderApp({ source, width: 980 });
  await openSession();
  return { source, user, first, missing, send: source.send };
}

test("a failed turn keeps its file and quote for one manual Resume and leaves newer words in the box", async () => {
  const { user, send, missing } = await conversation();
  expect(within(card()).getByText(path).className).toContain("wrap-anywhere");
  expect(
    within(card())
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual([place, empty, check]);
  expect(button(place).className).toContain("bg-accent");
  expect(screen.getByText("Folder missing")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  await user.type(field(), "A later idea{Enter}{Alt>}{Enter}{/Alt}");
  expect(button("Send").getAttribute("aria-disabled")).toBe("true");
  expect(send).not.toHaveBeenCalled();
  const checking = deferred<Outcome<boolean>>();
  missing.mockReturnValueOnce(checking.promise);
  clicked(check);
  expect(within(card()).getByRole("status").textContent).toMatch(/Checking/);
  for (const name of [place, empty, check])
    expect(button(name).hasAttribute("data-disabled")).toBe(true);
  clicked(check);
  expect(missing).toHaveBeenCalledTimes(2);
  await act(async () => checking.resolve(failed("The computer is offline.")));
  expect(within(card()).getByRole("status").textContent).toContain("The computer is offline.");
  await user.click(button(check));
  expect(within(card()).getByRole("status").textContent).toContain("still missing");
  missing.mockResolvedValueOnce(ok(false));
  await user.click(button(check));
  expect(screen.queryByText(check)).toBeNull();
  expect(send).not.toHaveBeenCalled();
  const sending = deferred<Outcome<void>>();
  send.mockReturnValueOnce(sending.promise);
  await user.dblClick(button("Resume"));
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "a",
    message,
    "start",
    ["picture"],
    true,
    expect.any(String),
    undefined,
    quotes,
  );
  await act(async () => sending.resolve(ok(undefined)));
  expect(field().value).toBe("A later idea");
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  expect(button("Send")).toBeTruthy();
});

test("a rejected message stays editable through cancellation and a stale confirmation, then resumes only from the box", async () => {
  const { source, user, send, first } = await conversation("draft");
  const move = vi
    .spyOn(source, "continueWithoutFolder")
    .mockResolvedValueOnce(failed("The folder changed."));
  const draft = sessionDraft(source, "a");
  act(() =>
    draft.update({
      text: "Draw it",
      chips: uploaded([file]),
      excerpts: [{ kind: "quote", source: "Reply", text: "Idea", place: { item: "i1", seq: 1 } }],
    }),
  );
  send.mockResolvedValueOnce(failed("Folder not found", "not_found"));
  await user.click(button("Send"));
  await screen.findByText(empty);
  const original = send.mock.calls[0]!;
  expect(original[1]).toBe(message);
  expect(original[3]).toEqual(["picture"]);
  expect(original[7]).toHaveLength(1);
  expect(field().value).toBe("Draw it");
  await user.click(button(empty));
  const dialog = () => within(screen.getByRole("dialog"));
  expect(
    dialog().getByText(/Only this session.*conversation stays here.*No files will move/),
  ).toBeTruthy();
  await user.click(dialog().getByRole("button", { name: "Cancel" }));
  expect(move).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(button(empty)));
  await user.click(button(empty));
  await user.click(dialog().getByRole("button", { name: "Continue" }));
  expect(within(card()).getByRole("status").textContent).toBe("The folder changed.");
  expect(field().value).toBe("Draw it");
  const waiting = deferred<Outcome<string>>();
  move.mockReturnValueOnce(waiting.promise);
  await user.click(button(empty));
  await user.click(dialog().getByRole("button", { name: "Continue" }));
  expect(button(place).hasAttribute("data-disabled")).toBe(true);
  expect(move).toHaveBeenLastCalledWith("a", "p1");
  await act(async () => {
    source.put({
      sessions: [{ ...first, project: "fresh" }],
      projects: [{ ...project("fresh"), withoutFolder: true }],
    });
    waiting.resolve(ok("fresh"));
  });
  expect(screen.getByRole("button", { name: "No folder" })).toBeTruthy();
  expect(source.getState()?.sessions.find((row) => row.id === "b")?.project).toBe("p1");
  expect(send).toHaveBeenCalledTimes(1);
  await user.dblClick(button("Resume"));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1]?.[1]).toBe(original[1]);
  expect(send.mock.calls[1]?.[3]).toEqual(original[3]);
  expect(send.mock.calls[1]?.[7]).toEqual(original[7]);
  expect(field().value).toBe("");
});

test("the picker starts at home, cancels back to its button and confirms the exact replacement for both sessions", async () => {
  const { source, user, missing } = await conversation();
  await openSession("b");
  expect(card()).toBeTruthy();
  await openSession();
  const home = "/home/ada";
  const list = vi.spyOn(source, "listFolder").mockResolvedValue(
    ok({
      path: home,
      home,
      parent: "/home",
      truncated: false,
      entries: [{ name: "notes", readable: true, link: false, git: true }],
    }),
  );
  const move = vi
    .spyOn(source, "relocateProject")
    .mockResolvedValueOnce(
      ok({ warning: "A different repository.", confirm: "reviewed", missing: [] }),
    )
    .mockResolvedValue(ok({ warning: "", confirm: "", missing: [] }));
  await user.click(button(place));
  const folder = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Folder" });
  expect(list).toHaveBeenCalledWith({ hidden: false });
  expect(folder().value).toBe(home);
  expect(screen.getByText(/every session that uses it/)).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button(place)));
  expect(move).not.toHaveBeenCalled();
  await user.click(button(place));
  await user.clear(folder());
  await user.type(folder(), "/code/renamed{Enter}");
  expect(move).toHaveBeenCalledWith("p1", "/code/renamed", undefined);
  expect(screen.getByText("A different repository.")).toBeTruthy();
  await user.click(button("Use this folder anyway"));
  expect(move).toHaveBeenLastCalledWith("p1", "/code/renamed", "reviewed");
  expect(button("Resume")).toBeTruthy();
  missing.mockResolvedValue(ok(false));
  act(() => source.put({ projects: [project("p1", "Sketches", "/code/renamed")] }));
  await openSession("b");
  expect(screen.queryByText(check)).toBeNull();
  expect(button("Resume")).toBeTruthy();
});

test("a pending check survives a session switch and clears every affected card on this computer", async () => {
  const { missing, send } = await conversation();
  const request = deferred<Outcome<boolean>>();
  missing.mockReturnValueOnce(request.promise);
  clicked(check);
  await openSession("b");
  expect(card()).toBeTruthy();
  await openSession();
  expect(button(empty).hasAttribute("data-disabled")).toBe(true);
  clicked(check);
  expect(missing).toHaveBeenCalledTimes(3);
  await act(async () => request.resolve(ok(false)));
  expect(button("Resume")).toBeTruthy();
  expect(screen.queryByText("Folder missing")).toBeNull();
  await openSession("b");
  expect(button("Resume")).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

test("a check on another client unblocks both sessions at the original path without sending", async () => {
  const { source, missing, send } = await conversation();
  await openSession("b");
  const folder = project("p1", "Sketches", path);
  act(() => source.put({ projects: [{ ...folder, folderMissing: true }] }));
  act(() => source.put({ projects: [folder, { ...project("p2"), folderMissing: false }] }));
  expect(screen.getAllByText("Folder missing")).toHaveLength(2);
  act(() => source.put({ projects: [{ ...folder, folderMissing: false }] }));
  expect(screen.queryByText("Folder missing")).toBeNull();
  expect(button("Resume")).toBeTruthy();
  await openSession();
  expect(button("Resume")).toBeTruthy();
  expect(missing).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});

test("a relocation from another client clears the failure in the list for unopened conversations too", async () => {
  const { source, missing } = await conversation();
  await openSession("b");
  expect(screen.getAllByText("Folder missing")).toHaveLength(2);
  missing.mockResolvedValue(ok(false));
  act(() => source.put({ projects: [project("p1", "Sketches", "/home/ada/renamed")] }));
  expect(screen.queryByText("Folder missing")).toBeNull();
  expect(button("Resume")).toBeTruthy();
  await openSession();
  expect(button("Resume")).toBeTruthy();
});

test("changing to an older server clears recovery and keeps its own relocation and retry controls", async () => {
  const { source } = await conversation();
  expect(card()).toBeTruthy();
  act(() => source.reconnect([projectRelocationFeature]));
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(button(place)).toBeTruthy();
  expect(screen.queryByText(empty)).toBeNull();
});

test("the original draft can be recovered again if the folder disappears before Resume", async () => {
  const { user, send, missing } = await conversation("draft");
  send
    .mockResolvedValueOnce(failed("Gone", "not_found"))
    .mockResolvedValueOnce(failed("Gone again", "not_found"));
  await user.type(field(), "Start{Enter}");
  for (const attempts of [1, 2]) {
    await screen.findByText(check);
    expect(field().value).toBe("Start");
    expect(send).toHaveBeenCalledTimes(attempts);
    missing.mockResolvedValueOnce(ok(false));
    await user.click(button(check));
    expect(button("Resume")).toBeTruthy();
    await user.dblClick(button("Resume"));
  }
  await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(send.mock.calls.map((call) => call[1])).toEqual(["Start", "Start", "Start"]);
  expect(field().value).toBe("");
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
});

test("editing a rejected draft uses Send for the new words and never submits the old copy", async () => {
  const { user, send, missing } = await conversation("draft");
  send.mockResolvedValueOnce(failed("Missing folder", "not_found"));
  await user.type(field(), "One{Enter}");
  await screen.findByText(empty);
  await user.type(field(), " more{Enter}");
  missing.mockResolvedValueOnce(ok(false));
  await user.click(button(check));
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
  await user.click(button("Send"));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1]?.[1]).toBe("One more");
});

test("choosing the same words from a different item changes a returned draft", async () => {
  const { source, user, send, missing } = await conversation("draft");
  const draft = sessionDraft(source, "a");
  const selectQuote = (item: string, seq: number) =>
    act(() =>
      draft.update({
        text: "Draw it",
        excerpts: [{ kind: "quote", source: "Reply", text: "Idea", place: { item, seq } }],
      }),
    );
  selectQuote("i1", 1);
  send.mockResolvedValueOnce(failed("Missing folder", "not_found"));
  await user.click(button("Send"));
  await screen.findByText(empty);
  selectQuote("i2", 2);
  missing.mockResolvedValueOnce(ok(false));
  await user.click(button(check));
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  await user.click(button("Send"));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1]?.[7]).toEqual([{ item: "i2", seq: 2, start: 0, end: 6 }]);
});

test("a turn with agent work is never replayed after the folder comes back", async () => {
  const { user, missing, send } = await conversation("worked");
  missing.mockResolvedValueOnce(ok(false));
  await user.click(button(check));
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  expect(button("Send")).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

test("ordinary failures and older servers keep Try again, and a missing worktree still blocks sending", async () => {
  const { user, source } = await conversation("ordinary");
  expect(button("Try again")).toBeTruthy();
  expect(screen.queryByText(place)).toBeNull();
  vi.mocked(source.projectMissing).mockResolvedValue(ok(true));
  act(() => source.reconnect([projectRelocationFeature]));
  expect(await screen.findByText(place)).toBeTruthy();
  expect(button("Try again")).toBeTruthy();
  expect(screen.queryByText(empty)).toBeNull();
  act(() =>
    source.put({
      sessions: [session("a", { state: "error", worktree: { branch: "notes", state: "missing" } })],
    }),
  );
  vi.spyOn(source, "listFolder").mockResolvedValue(
    ok({ path: "/new", home: "/new", parent: "/", entries: [], truncated: false }),
  );
  vi.spyOn(source, "relocateProject").mockResolvedValue(
    ok({ warning: "", confirm: "", missing: [{ folder: "/missing" }] }),
  );
  await user.click(button(place));
  await user.click(button("Use this folder"));
  expect(await screen.findByText(/Worktrees not found: \/missing/)).toBeTruthy();
  await user.type(field(), "Wait{Enter}");
  expect(button("Try again").hasAttribute("data-disabled")).toBe(true);
  expect(source.send).not.toHaveBeenCalled();
});
