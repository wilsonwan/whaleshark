import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { createMockFilesSource } from "../test/files";
import { showToolsTab } from "../shell";
import { project, session } from "../test/sessions";
import { toolItem } from "../test/timeline";
import { createMockDictationSource, createMockSource, renderApp } from "../test/app";
import { expect, test, vi } from "vite-plus/test";
import { writeSavedSetting } from "../saved-settings";
import { connectedState } from "../test/server";
import { openSession, startWithEdits } from "../test/git";
import { commentsMessage, commentsOf, SessionComments } from "./comments";
import { resetComments } from "./index";

test("a line comment owns the shortcut, cancels in place and waits for speech on Add and Save", async () => {
  let next: () => void;
  const dictation = createMockDictationSource({
    pieces: ["on mobile", "today"],
    ticker: (run) => {
      next = run;
      return () => {};
    },
  });
  const tick = () => act(async () => next());
  const { user, show, send } = await startWithEdits("idle", dictation);
  const { file, panel } = await show();
  const editor = within(file);
  const button = (name: string) => editor.getByRole("button", { name });
  const field = () => editor.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
  const message = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Message/ });
  await user.type(message, "Main draft");
  await user.click(button("Comment on line 1"));
  await user.keyboard("Try");
  await act(async () => {
    fireEvent.keyDown(field(), { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
  });
  await tick();
  expect(field().value).toBe("Try on mobile");
  await user.keyboard("{Escape}");
  expect(field().value).toBe("Try");
  await user.click(button("Dictate"));
  await user.click(button("Add"));
  expect(field().value).toBe("Try");
  await tick();
  await user.click(button("Change the comment: Try on mobile"));
  await user.click(button("Dictate"));
  await tick();
  field().setSelectionRange(4, 13);
  await user.paste("again");
  await user.click(button("Save"));
  await user.click(button("Save"));
  await tick();
  button("Change the comment: Try again today on mobile");
  expect(within(panel).getByRole("button", { name: "Send 1 comment" })).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  expect(message.value).toBe("Main draft");
});

test("moving to another line waits for the final words on the previous line", async () => {
  let tick = () => {};
  const dictation = createMockDictationSource({
    pieces: ["this line"],
    ticker: (run) => {
      tick = run;
      return () => {};
    },
  });
  const { user, show } = await startWithEdits("idle", dictation);
  const { file } = await show();
  const editor = within(file);
  const button = (name: string) => editor.getByRole("button", { name });
  const field = () => editor.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
  await user.click(button("Comment on line 1"));
  await user.keyboard("Check");
  await user.click(button("Dictate"));
  await user.click(button("Comment on line 2"));
  expect(field().value).toBe("Check");
  await act(async () => tick());
  button("Change the comment: Check this line");
  expect(field().value).toBe("");
  expect(document.activeElement).toBe(field());
});

test("line comments wait for the end when selected", async () => {
  writeSavedSetting("sessions.waitForEnd", true);
  const { user, send, show } = await startWithEdits("working");
  const { panel, file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Name it{Enter}");
  await user.click(within(panel).getByRole("button", { name: "Send 1 comment" }));
  expect(send).toHaveBeenCalledWith("s1", expect.any(String), "queue");
});

test("comments on lines wait, can be changed, removed and brought back, and go to the session in one message", async () => {
  const { user, send, show } = await startWithEdits();
  const { panel, file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.type(within(file).getByRole("textbox", { name: "Comment" }), "Name it{Enter}");
  await user.click(within(file).getByRole("button", { name: "Comment on removed line 1" }));
  expect(within(panel).getByRole("button", { name: "Send 1 comment" })).toBeTruthy();
  await user.keyboard("Keep this");
  await user.click(within(file).getByRole("button", { name: "Add" }));
  await user.click(within(panel).getByRole("button", { name: "Comment on line 2" }));
  await user.keyboard("Not this{Escape}");
  expect(within(panel).queryByText("Not this")).toBeNull();

  await user.click(within(file).getByRole("button", { name: "Change the comment: Name it" }));
  await user.keyboard(" well{Enter}");
  within(file).getByText("Name it well");

  await user.click(within(panel).getByRole("button", { name: "Show the comments" }));
  const list = await screen.findByRole("dialog", { name: "Comments" });
  within(list).getByText("src/a.ts, removed line 1");
  await user.click(within(list).getAllByRole("button", { name: "Remove the comment" })[0]!);
  await user.keyboard("{Escape}");
  expect(within(file).queryByText("Name it well")).toBeNull();
  await user.click(await within(panel).findByRole("button", { name: "Undo" }));

  await user.click(within(panel).getByRole("button", { name: "Send 2 comments" }));
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "s1",
    [
      "src/a.ts, line 1\n> new one\n\nName it well",
      "src/a.ts, removed line 1\n> old one\n\nKeep this",
    ].join("\n\n"),
    "start",
  );
  await waitFor(() => expect(within(panel).queryByRole("button", { name: /^Send/ })).toBeNull());
  expect(within(file).queryByText("Keep this")).toBeNull();
});

test("the comments can go into the message box, to write more around them", async () => {
  const { user, send, show } = await startWithEdits();
  const { panel, file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Name it{Enter}");
  await user.click(within(panel).getByRole("button", { name: "Add to message" }));
  expect(within(panel).queryByRole("button", { name: /^Send/ })).toBeNull();
  const field = screen.getByRole("textbox", { name: /^Message/ });
  expect(document.activeElement).toBe(field);
  screen.getByRole("group", { name: "Words from 1 comment" });
  await user.keyboard("Then run the tests{Enter}");
  await waitFor(() => expect(send).toHaveBeenCalled());
  expect(send.mock.lastCall?.[1]).toBe(
    "src/a.ts, line 1\n> new one\n\nName it\n\nThen run the tests",
  );
});

test("comments still wait after reopening if the message could not be saved", async () => {
  const { user, show, leave } = await startWithEdits();
  const { panel, file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Name it{Enter}");
  const setItem = localStorage.setItem.bind(localStorage);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (key.startsWith("whaleshark.draft.")) throw new Error("full");
    setItem(key, value);
  });
  await user.click(within(panel).getByRole("button", { name: "Add to message" }));
  write.mockRestore();
  const failure = within(panel).queryByText("Could not save the message on this device.");
  resetComments();
  await leave();
  const again = await show();
  expect(within(again.file).queryByText("Name it")).toBeTruthy();
  expect(failure).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Words from 1 comment" })).toBeNull();
  await user.click(within(again.panel).getByRole("button", { name: "Add to message" }));
  screen.getByRole("group", { name: "Words from 1 comment" });
});

test("retrying the same comments after reopening sends one message", async () => {
  const { user, source, send, show, leave } = await startWithEdits();
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: connectedState(1, undefined, ["message-keys"]),
    live: true,
    tooOld: false,
    machine: "Computer",
  });
  const { panel, file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 2" }));
  await user.keyboard("Name it{Enter}");
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Why?{Enter}");
  const button = within(panel).getByRole("button", { name: "Send 2 comments" });
  const setItem = localStorage.setItem.bind(localStorage);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (key === "whaleshark.comments") throw new Error("full");
    setItem(key, value);
  });
  await user.click(button);
  write.mockRestore();
  expect(send).not.toHaveBeenCalled();
  const messages = new Map<string, string>();
  send.mockImplementation(async (_session, text, _delivery, _ids, _again, key) => {
    messages.set(key!, text);
    if (send.mock.calls.length === 1)
      return {
        ok: false,
        failure: { code: "connection_lost", message: "The connection was lost." },
      };
    return { ok: true, value: undefined };
  });
  await user.click(button);
  resetComments();
  await leave();
  const again = await show();
  await user.click(within(again.panel).getByRole("button", { name: "Send 2 comments" }));
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]![5]).toBeTruthy();
  expect(send.mock.calls[1]![1]).toBe(send.mock.calls[0]![1]);
  expect(messages.size).toBe(1);
  expect(new SessionComments("s1").waiting()).toEqual([]);
});

function twoComments(session: string) {
  const comments = new SessionComments(session);
  for (const line of [1, 2]) {
    comments.open("a", { side: "new", line, code: "a", at: "0:0:" + line });
    comments.write("Note " + line);
    comments.save();
  }
  return comments;
}

test("an older app can edit a batch without the old key swallowing the edit", () => {
  const comments = twoComments("older");
  const key = comments.prepareKey(commentsMessage(comments.waiting()));
  expect(key).toBeTruthy();
  const stored = JSON.parse(localStorage.getItem("whaleshark.comments")!) as {
    older: [object, object];
  };
  stored.older[1] = { ...stored.older[1], text: "Edited" };
  localStorage.setItem("whaleshark.comments", JSON.stringify(stored));
  const reopened = new SessionComments("older");
  const text = commentsMessage(reopened.ready()!);
  expect(text).toContain("Edited");
  expect(reopened.prepareKey(text)).not.toBe(key);
});

test("removing the same comment in a stale tab preserves the remaining message key", () => {
  const first = twoComments("tabs");
  const stale = new SessionComments("tabs");
  first.remove(first.waiting()[1]!);
  const key = first.prepareKey(commentsMessage(first.waiting()));
  expect(key).toBeTruthy();
  stale.remove(stale.waiting()[1]!);
  const reopened = new SessionComments("tabs");
  expect(reopened.prepareKey(commentsMessage(reopened.ready()!))).toBe(key);
});

test.each([true, false])(
  "undo keeps the retry key but sending in another tab retires it (checked before writing: %s)",
  (checkFirst) => {
    const write = (tab: SessionComments) => {
      tab.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
      tab.write("Check this");
      tab.save();
    };
    const first = new SessionComments("retry");
    write(first);
    const key = first.prepareKey(commentsMessage(first.ready()!));
    expect(key).toBeTruthy();
    const second = new SessionComments("retry");
    second.remove(second.waiting()[0]!);
    second.undoRemove();
    expect(second.prepareKey(commentsMessage(second.ready()!))).toBe(key);
    const retry = first.ready()!;
    expect(first.prepareKey(commentsMessage(retry))).toBe(key);
    first.sent(retry);
    if (checkFirst) {
      expect(second.ready()).toBeNull();
      expect(second.waiting()).toEqual([]);
    }
    write(second);
    const next = second.prepareKey(commentsMessage(second.ready()!));
    expect(next).toBeTruthy();
    expect(next).not.toBe(key);
  },
);

test("an identical replacement from another tab gets a new message key", () => {
  const first = twoComments("replacement");
  const text = commentsMessage(first.ready()!);
  const key = first.prepareKey(text);
  expect(key).toBeTruthy();
  const second = new SessionComments("replacement");
  const retry = second.ready()!;
  expect(second.prepareKey(commentsMessage(retry))).toBe(key);
  second.sent(retry);
  twoComments("replacement");
  expect(first.ready()).toBeNull();
  expect(commentsMessage(first.ready()!)).toBe(text);
  const next = first.prepareKey(text);
  expect(next).toBeTruthy();
  expect(next).not.toBe(key);
});

test("undo preserves the retry key for comments on both sides of the same line", () => {
  const comments = new SessionComments("sides");
  for (const side of ["new", "old"] as const) {
    comments.open("a", { side, line: 1, code: side, at: side });
    comments.write(side);
    comments.save();
  }
  const text = commentsMessage(comments.ready()!);
  const key = comments.prepareKey(text);
  comments.remove(comments.waiting()[0]!);
  comments.undoRemove();
  const reopened = new SessionComments("sides");
  expect(commentsMessage(reopened.ready()!)).toBe(text);
  expect(reopened.prepareKey(text)).toBe(key);
});

test("changing a waiting comment gives the new message its own key", () => {
  const comments = new SessionComments("edited");
  comments.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  comments.write("First");
  comments.save();
  const key = comments.prepareKey(commentsMessage(comments.waiting()));
  const reopened = new SessionComments("edited");
  reopened.edit(reopened.waiting()[0]!);
  reopened.write("Second");
  reopened.save();
  const changed = new SessionComments("edited");
  expect(changed.prepareKey(commentsMessage(changed.waiting()))).not.toBe(key);
});

test("a comment that could not be sent stays with the reason, and what is typed or waits is there again after the page was left or the app closed", async () => {
  const { user, send, show, leave } = await startWithEdits("working");
  const { panel, file } = await show();
  await user.click(within(panel).getByRole("button", { name: "Side by side" }));
  await user.click(within(file).getByRole("button", { name: "Comment on line 2" }));
  await user.keyboard("Half a tho");
  resetComments();
  await leave();
  const again = await show();
  await user.type(within(again.file).getByRole("textbox", { name: "Comment" }), "ught{Enter}");
  send.mockResolvedValueOnce({
    ok: false,
    failure: { code: "connection_lost", message: "The connection was lost." },
  });
  await user.click(within(again.panel).getByRole("button", { name: "Send 1 comment" }));
  expect(send.mock.lastCall?.[2]).not.toBe("start");
  within(again.panel).getByText("The connection was lost.");
  within(again.file).getByText("Half a thought");

  resetComments();
  await leave();
  within((await show()).file).getByText("Half a thought");
});

test("an unfinished edit reopens separately from the waiting comment until saved or cancelled", () => {
  const comments = new SessionComments("edit");
  const key = "sk-" + "0".repeat(40) + "WXYZ";
  comments.open("a", { side: "old", line: 2, code: key, at: "0:0:1", section: "staged" });
  comments.write("Original");
  comments.save();
  comments.edit(comments.waiting()[0]!);
  comments.write("Check " + key);

  const again = new SessionComments("edit");
  const original = again.waiting()[0]!;
  expect(original.text).toBe("Original");
  expect(again.draft()).toEqual({ ...original, text: "Check sk-••••••••WXYZ" });
  expect(again.ready()).toBeNull();
  again.close();
  const cancelled = new SessionComments("edit");
  expect(cancelled.draft()).toBeNull();
  expect(cancelled.waiting()).toEqual([original]);

  cancelled.edit(original);
  cancelled.write("Changed");
  new SessionComments("edit").save();
  const saved = new SessionComments("edit");
  expect(saved.draft()).toBeNull();
  expect(saved.waiting()).toEqual([{ ...original, text: "Changed" }]);
});

test.each(["original", "restored"])(
  "switching lines skips a draft already added by the %s tab",
  (tab) => {
    const first = new SessionComments("switch");
    first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
    first.write("Once");
    const second = new SessionComments("switch");
    expect(second.draft()?.text).toBe("Once");
    const [saving, switching] = tab === "original" ? [first, second] : [second, first];
    saving.save();
    switching.open("a", { side: "new", line: 2, code: "b", at: "0:0:1" });
    expect(new SessionComments("switch").waiting()).toEqual(saving.waiting());
  },
);

test("switching lines leaves a restored draft unfinished until added or cancelled", () => {
  const first = new SessionComments("later");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("One");
  const second = new SessionComments("later");
  second.open("a", { side: "new", line: 2, code: "b", at: "0:0:1" });
  second.write("Two");

  const reopened = new SessionComments("later");
  expect(reopened.waiting()).toEqual([]);
  expect(reopened.draft()).toMatchObject({ line: 2, text: "Two" });
  reopened.close();
  expect(reopened.draft()).toMatchObject({ line: 1, text: "One" });
  second.close();
  expect(second.draft()).toEqual(first.draft());
});

test("cancelling without typing leaves another tab's live edit alone", () => {
  const first = twoComments("live");
  first.edit(first.waiting()[0]!);
  first.write("Started");
  const second = new SessionComments("live");
  expect(second.draft()?.text).toBe("Started");
  second.open("a", { side: "new", line: 3, code: "c", at: "0:0:2" });
  first.write("Still editing");
  second.edit(second.waiting()[0]!);
  expect.soft(second.draft()?.text).toBe("Note 1");
  second.close();
  expect(new SessionComments("live").draft()?.text).toBe("Still editing");
});

test("saving an untouched recovered edit keeps another tab's saved correction", () => {
  const first = twoComments("correction");
  first.edit(first.waiting()[0]!);
  first.write("Started");
  const second = new SessionComments("correction");
  expect(second.draft()?.text).toBe("Started");
  first.write("Correction");
  first.save();
  second.save();
  expect(second.draft()).toBeNull();
  expect(second.waiting()[0]?.text).toBe("Correction");
  expect(new SessionComments("correction").waiting()[0]?.text).toBe("Correction");
});

test("saving an edit reuses its draft slot after another draft is cancelled", () => {
  const first = twoComments("slots");
  const second = new SessionComments("slots");
  first.open("a", { side: "new", line: 3, code: "c", at: "0:0:2" });
  first.write("Other");
  second.edit(second.waiting()[0]!);
  second.write("Earlier");
  expect(localStorage.getItem("whaleshark.comments.draft.slots")).toContain("Other");
  expect(new SessionComments("slots").draft()).toEqual(second.draft());
  first.close();
  first.edit(first.waiting()[0]!);
  first.write("Correction");
  first.save();

  const reopened = new SessionComments("slots");
  expect(reopened.waiting()[0]?.text).toBe("Correction");
  expect(reopened.draft()).toBeNull();
});

test("unfinished comments from two tabs reopen on their own lines before either is added", () => {
  const first = new SessionComments("unfinished");
  const second = new SessionComments("unfinished");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("One");
  second.open("a", { side: "new", line: 2, code: "b", at: "0:0:1" });
  second.write("Two");

  const reopened = new SessionComments("unfinished");
  expect(reopened.waiting()).toEqual([]);
  const one = reopened.draft();
  reopened.save();
  const two = reopened.draft();
  expect([one, two]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ line: 1, text: "One" }),
      expect.objectContaining({ line: 2, text: "Two" }),
    ]),
  );
  expect(new SessionComments("unfinished").draft()).toEqual(two);
  reopened.close();
  expect(new SessionComments("unfinished").draft()).toBeNull();
});

test("cancelling a detached draft shows the other tab's unfinished text", async () => {
  const { user, show } = await startWithEdits();
  const first = new SessionComments("s1");
  const second = new SessionComments("s1");
  first.open("gone", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("One");
  second.open("gone", { side: "new", line: 2, code: "b", at: "0:0:1" });
  second.write("Two");
  resetComments();
  const { panel } = await show();
  const field = () => within(panel).getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
  expect(field().value).toBe("Two");
  await user.type(field(), " more");
  await user.click(within(panel).getByRole("button", { name: "Cancel" }));
  expect(field().value).toBe("One");
});

test("two tabs can add drafts on different lines", () => {
  const first = new SessionComments("lines");
  const second = new SessionComments("lines");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("One");
  second.open("a", { side: "new", line: 2, code: "b", at: "0:0:1" });
  second.write("Two");
  first.save();
  expect(new SessionComments("lines").draft()?.text).toBe("Two");
  second.save();
  expect(new SessionComments("lines").waiting()).toMatchObject([{ text: "One" }, { text: "Two" }]);
});

test.each(["Once ", "Once more"])(
  "typing %j after another tab saves keeps one comment with the draft ID",
  (text) => {
    const first = new SessionComments("space");
    first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
    first.write("Once");
    const id = first.draft()!.id;
    new SessionComments("space").save();
    first.write(text);
    first.open("a", { side: "new", line: 2, code: "b", at: "0:0:1" });
    expect(new SessionComments("space").waiting()).toMatchObject([{ id, text: text.trim() }]);
  },
);

test("switching lines keeps local text that failed to save after another tab cleared the draft", () => {
  const first = new SessionComments("local");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("First");
  new SessionComments("local").close();
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("full");
  });
  first.write("First and second");
  expect(first.saved()).toBe(false);
  write.mockRestore();
  first.open("a", { side: "new", line: 2, code: "b", at: "0:0:1" });
  expect(new SessionComments("local").waiting()).toMatchObject([{ text: "First and second" }]);
});

test("removing a waiting comment clears its unfinished edit from another tab", () => {
  const first = new SessionComments("remove");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("Original");
  first.save();
  const second = new SessionComments("remove");
  first.edit(first.waiting()[0]!);
  first.write("Edited");
  expect(new SessionComments("remove").draft()?.text).toBe("Edited");
  second.remove(second.waiting()[0]!);
  const again = new SessionComments("remove");
  expect(again.waiting()).toEqual([]);
  expect(again.draft()).toBeNull();
  first.open("a", { side: "new", line: 2, code: "b", at: "0:0:1" });
  expect(new SessionComments("remove").waiting()).toEqual([]);
});

test("typing after another tab removes a comment cannot restore it on restart or save", () => {
  const first = new SessionComments("deleted");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("Original");
  first.save();
  const second = new SessionComments("deleted");
  first.edit(first.waiting()[0]!);
  first.write("Edited");
  second.remove(second.waiting()[0]!);
  first.write("Edited again");
  expect.soft(new SessionComments("deleted").draft()).toBeNull();
  first.save();
  expect(new SessionComments("deleted").waiting()).toEqual([]);
});

test("retrying removal after Undo expires clears the stored edit", () => {
  const first = new SessionComments("retry-remove");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("Original");
  first.save();
  const second = new SessionComments("retry-remove");
  first.edit(first.waiting()[0]!);
  first.write("Edited");
  const key = "whaleshark.comments.draft.retry-remove";
  expect(localStorage.getItem(key)).toContain("Edited");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("full");
  });
  second.remove(second.waiting()[0]!);
  write.mockRestore();
  expect(second.saved()).toBe(false);
  second.forgetRemoved();
  second.persist();
  expect(second.saved()).toBe(true);
  expect(localStorage.getItem(key)).toBeNull();
});

test("cancelling in one tab keeps a newer draft in another", () => {
  const first = new SessionComments("tabs");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("First");
  new SessionComments("tabs").write("Second");
  first.close();
  expect(new SessionComments("tabs").draft()?.text).toBe("Second");
});

test("a failed draft write can be retried without adding the comment", () => {
  const comments = new SessionComments("retry");
  comments.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("full");
  });
  comments.write("Still typing");
  write.mockRestore();
  expect(comments.saved()).toBe(false);
  comments.persist();
  expect(comments.saved()).toBe(true);
  const again = new SessionComments("retry");
  expect(again.draft()?.text).toBe("Still typing");
  expect(again.waiting()).toEqual([]);
});

test("waiting comments survive reopening all 51 sessions", () => {
  const sessions = Array.from({ length: 51 }, (_, index) => `s${index}`);
  for (const session of sessions) {
    const comments = commentsOf(session);
    comments.open("a.ts", { side: "new", line: 1, code: "let a", at: "0:0:0" });
    comments.write(`Check ${session}`);
    comments.save();
  }

  resetComments();
  for (const session of sessions) {
    expect(commentsOf(session).waiting()).toMatchObject([{ text: `Check ${session}` }]);
  }
});

test("only idle, saved sessions can leave the comment cache", () => {
  const draft = commentsOf("draft");
  draft.open("a.ts", { side: "new", line: 1, code: "let a", at: "0:0:0" });
  draft.write("Still typing");
  const first = commentsOf("first");
  for (let index = 0; index < 50; index++) commentsOf(`s${index}`);

  expect(commentsOf("draft").file("a.ts").open?.text).toBe("Still typing");
  expect(commentsOf("first")).not.toBe(first);
});

test("long lines wrap at first, and turning that off is remembered", async () => {
  const { user, show, leave } = await startWithEdits();
  const wrap = (panel: HTMLElement) => within(panel).getByRole("button", { name: "Wrap lines" });
  const { panel } = await show();
  expect(wrap(panel).getAttribute("aria-pressed")).toBe("true");
  await user.click(wrap(panel));
  await leave();
  expect(wrap((await show()).panel).getAttribute("aria-pressed")).toBe("false");
});

test("Find keeps focus when it opens a file with an unfinished comment", async () => {
  const { user, show } = await startWithEdits();
  const { panel, file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Draft");
  await user.click(within(file).getByRole("button", { expanded: true }));
  await user.keyboard("{Control>}f{/Control}new{Enter}");
  const input = within(panel).getByRole<HTMLInputElement>("textbox", { name: "Find in changes" });
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("new");
  expect(within(file).getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" }).value).toBe(
    "Draft",
  );
  expect(within(panel).queryByRole("button", { name: "Send 1 comment" })).toBeNull();
});

test("removing a comment during editing sends only the remaining comment", async () => {
  const { user, send, show } = await startWithEdits();
  const { panel, file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Drop this{Enter}");
  await user.click(within(file).getByRole("button", { name: "Comment on removed line 1" }));
  await user.keyboard("Keep this{Enter}");
  await user.click(within(file).getByRole("button", { name: "Change the comment: Drop this" }));
  await user.click(within(panel).getByRole("button", { name: "Show the comments" }));
  const list = await screen.findByRole("dialog", { name: "Comments" });
  await user.click(within(list).getAllByRole("button", { name: "Remove the comment" })[0]!);
  await user.keyboard("{Escape}");
  await user.click(within(panel).getByRole("button", { name: "Send 1 comment" }));
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "s1",
    "src/a.ts, removed line 1\n> old one\n\nKeep this",
    "start",
  );
});

test("a warning lets the writer save waiting comments again before reopening", async () => {
  const { user, show, leave } = await startWithEdits();
  const { panel, file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("First{Enter}");
  const setItem = localStorage.setItem.bind(localStorage);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (key === "whaleshark.comments") throw new Error("full");
    setItem(key, value);
  });
  await user.click(within(file).getByRole("button", { name: "Comment on removed line 1" }));
  await user.keyboard("Second{Enter}");
  write.mockRestore();
  expect(within(panel).queryByText(/Could not save comment changes/)).toBeTruthy();
  await user.click(within(panel).getByRole("button", { name: "Retry saving" }));
  expect(within(panel).queryByText(/Could not save comment changes/)).toBeNull();
  resetComments();
  await leave();
  const again = await show();
  within(again.file).getByText("First");
  within(again.file).getByText("Second");
});

test("tabs merge new comments and keep edits and removals made in the other tab", () => {
  const first = new SessionComments("shared");
  const second = new SessionComments("shared");
  for (const [tab, text] of [
    [first, "One"],
    [second, "Two"],
  ] as const) {
    tab.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
    tab.write(text);
    tab.save();
  }
  const reopened = () => new SessionComments("shared").waiting();
  expect(reopened().map((row) => row.text)).toEqual(["One", "Two"]);
  first.edit(first.waiting()[0]!);
  first.write("Updated");
  first.save();
  second.remove(second.waiting()[1]!);
  expect(reopened().map((row) => row.text)).toEqual(["Updated"]);
  first.sent(first.waiting().slice(0, 1));
  expect(reopened()).toEqual([]);
});

test("a hidden draft blocks sending and adding comments to a message", async () => {
  const { user, show } = await startWithEdits();
  const { panel, file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Ready{Enter}");
  await user.click(within(file).getByRole("button", { name: "Comment on removed line 1" }));
  await user.keyboard("Draft");
  await user.click(within(file).getByRole("button", { expanded: true }));
  for (const name of ["Send 1 comment", "Add to message"])
    expect(within(panel).getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
});

test("a correction started while sending reopens as a new draft after delivery", () => {
  const comments = new SessionComments("delivery");
  comments.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  comments.write("Original");
  comments.save();
  const sending = comments.ready()!;
  comments.edit(sending[0]!);
  comments.write("Correction");
  comments.sent(sending);

  const again = new SessionComments("delivery");
  expect(again.waiting()).toEqual([]);
  expect(again.draft()).toMatchObject({ text: "Correction", isNew: true });
  expect(again.draft()).toEqual(comments.draft());
  const id = again.draft()!.id;
  expect(id).not.toBe(sending[0]!.id);
  again.save();
  expect(again.waiting()).toEqual([{ ...sending[0], id, text: "Correction" }]);
});

test("sending an older copy leaves another tab's newer wording waiting", () => {
  const first = new SessionComments("sending");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("Original");
  first.save();
  const second = new SessionComments("sending");
  second.edit(second.waiting()[0]!);
  second.write("New wording");
  second.save();
  first.sent(first.waiting());
  expect(new SessionComments("sending").waiting()).toMatchObject([{ text: "New wording" }]);
});

test("undo in a stale tab keeps another tab's newer wording", () => {
  const first = new SessionComments("undo");
  first.open("a", { side: "new", line: 1, code: "a", at: "0:0:0" });
  first.write("Original");
  first.save();
  const second = new SessionComments("undo");
  first.edit(first.waiting()[0]!);
  first.write("Updated");
  first.save();
  second.remove(second.waiting()[0]!);
  second.undoRemove();
  expect(new SessionComments("undo").waiting()).toMatchObject([{ text: "Updated" }]);
});

test.each(["Send 1 comment", "Add to message"])(
  "%s checks for comments already sent in another tab",
  async (name) => {
    const { user, send, show } = await startWithEdits();
    const { panel, file } = await show();
    await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
    await user.keyboard("Ready{Enter}");
    const other = new SessionComments("s1");
    other.sent(other.waiting());
    await user.click(within(panel).getByRole("button", { name }));
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Words from 1 comment" })).toBeNull();
    expect(within(panel).queryByRole("button", { name })).toBeNull();
  },
);

test("a changed list is shown before sending the remaining comments", async () => {
  const { user, send, show } = await startWithEdits();
  const { panel, file } = await show();
  for (const line of [1, 2]) {
    await user.click(within(file).getByRole("button", { name: "Comment on line " + line }));
    await user.keyboard("Note " + line + "{Enter}");
  }
  const other = new SessionComments("s1");
  other.remove(other.waiting()[0]!);
  await user.click(within(panel).getByRole("button", { name: "Send 2 comments" }));
  expect(send).not.toHaveBeenCalled();
  await user.click(within(panel).getByRole("button", { name: "Send 1 comment" }));
  expect(send.mock.lastCall?.[1]).toBe("src/a.ts, line 2\n> new two\n\nNote 2");
});

test("Shift extends the editor in either direction without losing words or crossing sides", async () => {
  const { user, show, send } = await startWithEdits();
  const { file, panel } = await show();
  const button = (name: string) => within(file).getByRole("button", { name });
  fireEvent.keyDown(button("Comment on line 2"), { key: " " });
  await user.keyboard("Use both");
  fireEvent.click(button("Comment on removed line 1"), { shiftKey: true });
  within(panel).getByText(/same hunk/);
  fireEvent.keyDown(button("Comment on line 1"), { key: "Enter", shiftKey: true });
  expect(within(file).getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" }).value).toBe(
    "Use both",
  );
  expect(file.querySelectorAll("[data-selected]")).toHaveLength(2);
  expect(new SessionComments("s1").draft()).toMatchObject({
    line: 2,
    startLine: 1,
    code: "new one\nnew two",
    text: "Use both",
  });
  await user.keyboard("{Enter}");
  const card = button("Change the comment: Use both");
  expect(card.parentElement?.previousElementSibling?.textContent).toContain("new two");
  await user.click(button("Fold comment · lines 1–2"));
  expect(card.hidden).toBe(true);
  await user.click(button("Show comment · lines 1–2"));
  await user.click(card);
  await user.keyboard(" lines{Enter}");
  await user.click(within(panel).getByRole("button", { name: "Send 1 comment" }));
  expect(send.mock.lastCall?.[1]).toBe(
    "src/a.ts, lines 1–2\n> new one\n> new two\n\nUse both lines",
  );
});

test("a file passage and a diff range reopen and retry as one message", async () => {
  const { source, user, send, show, leave } = await startWithEdits();
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: connectedState(1, undefined, ["message-keys"]),
    live: true,
    tooOld: false,
    machine: "Computer",
  });
  const comments = commentsOf("s1");
  comments.open("cart.ts", {
    origin: "file",
    side: "new",
    startLine: 5,
    line: 6,
    at: "6",
    code: "  price\n  tax",
  });
  comments.write("Round this");
  comments.save();
  const { file, panel } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  fireEvent.click(within(file).getByRole("button", { name: "Comment on line 2" }), {
    shiftKey: true,
  });
  await user.keyboard("Keep both{Enter}");
  send.mockResolvedValueOnce({
    ok: false,
    failure: { code: "connection_lost", message: "Lost reply" },
  });
  await user.click(within(panel).getByRole("button", { name: "Send 2 comments" }));
  await leave();
  resetComments();
  const again = await show();
  await user.click(within(again.panel).getByRole("button", { name: "Send 2 comments" }));
  const text =
    "cart.ts, lines 5–6\n>   price\n>   tax\n\nRound this\n\nsrc/a.ts, lines 1–2\n> new one\n> new two\n\nKeep both";
  expect(send.mock.lastCall?.[1]).toBe(text);
  expect(send.mock.calls[0]![5]).toBeTruthy();
  expect(send.mock.lastCall?.[5]).toBe(send.mock.calls[0]![5]);
  expect(new SessionComments("s1").waiting()).toEqual([]);
});

test("a batch over the limit stays editable for both delivery actions", async () => {
  const { show, user, send } = await startWithEdits();
  const comments = commentsOf("s1");
  comments.open("a.ts", { origin: "file", side: "new", line: 1, at: "1", code: "x" });
  comments.write("x".repeat(100_000));
  comments.save();
  const { panel } = await show();
  for (const name of ["Send 1 comment", "Add to message"]) {
    await user.click(within(panel).getByRole("button", { name }));
    expect(within(panel).getByRole("alert").textContent).toContain("too long");
    expect(comments.waiting()).toHaveLength(1);
  }
  expect(send).not.toHaveBeenCalled();
});

test("both passages reach the session and appear again in the conversation", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1"), session("s2")],
    timelines: {
      s1: [
        toolItem(1, {
          kind: "edit",
          changes: [
            {
              path: "src/cart.ts",
              change: "modified",
              binary: false,
              hunks: [
                {
                  oldStart: 5,
                  newStart: 5,
                  lines: ["subtotal", "  **tax**", "total"].map((text) => ({
                    kind: "added" as const,
                    text,
                  })),
                },
              ],
            },
          ],
        }),
      ],
    },
  });
  const files = createMockFilesSource({ "fee.ts": { text: "1\n2\n3\n4\nfee\nrate" } });
  const send = vi.spyOn(source, "send");
  const { user } = renderApp({ source, files });
  await openSession("s1");
  const tab = async (name: "changes" | "files" | "git") => act(async () => showToolsTab(name));
  const button = (name: string) => screen.findByRole("button", { name });
  await tab("files");
  await user.click(await screen.findByRole("treeitem", { name: /^fee.ts,/ }));
  await user.click(await button("Select line 5"));
  fireEvent.click(await button("Select line 6"), { shiftKey: true });
  await user.click(await button("Comment"));
  await user.keyboard("Check rates{Enter}");
  await tab("changes");
  await user.click(await button("Comment on line 7"));
  fireEvent.click(await button("Comment on line 5"), { shiftKey: true });
  await user.keyboard("Round tax{Enter}");
  const row = (await button("Comment on line 7")).closest("[data-line]");
  expect(row?.nextElementSibling?.textContent).toContain("Round tax");
  await tab("git");
  await openSession("s2");
  resetComments();
  await openSession("s1");
  await tab("changes");
  await user.click(await button("Send 2 comments"));
  const expected =
    "fee.ts, lines 5–6\n> fee\n> rate\n\nCheck rates\n\nsrc/cart.ts, lines 5–7\n> subtotal\n>   **tax**\n> total\n\nRound tax";
  expect(send).toHaveBeenCalledExactlyOnceWith("s1", expected, "start");
  await openSession("s2");
  await openSession("s1");
  await waitFor(() =>
    expect(screen.getByRole("article", { name: "You" }).textContent).toContain(expected),
  );
});

test("a transferred range can be reviewed and sent from an empty message box", async () => {
  const { user, show, send } = await startWithEdits();
  const { file, panel } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  fireEvent.click(within(file).getByRole("button", { name: "Comment on line 2" }), {
    shiftKey: true,
  });
  await user.keyboard("Check both{Enter}");
  await user.click(within(panel).getByRole("button", { name: "Add to message" }));
  await user.click(screen.getByRole("button", { name: "Review 1 comment" }));
  const text = "src/a.ts, lines 1–2\n> new one\n> new two\n\nCheck both";
  expect((await screen.findByRole("dialog", { name: "Comments" })).textContent).toContain(text);
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(send.mock.lastCall?.[1]).toBe(text));
});

test("a changed first line leaves the original range in the waiting list", async () => {
  const { show, user } = await startWithEdits();
  const comments = commentsOf("s1");
  comments.open("src/a.ts", {
    side: "new",
    line: 2,
    startLine: 1,
    at: "0:0:2",
    code: "earlier one\nnew two",
  });
  comments.write("Check this pair");
  comments.save();
  const { panel, file } = await show();
  expect(within(file).queryByText("Check this pair")).toBeNull();
  await user.click(within(panel).getByRole("button", { name: "Show the comments" }));
  const list = await screen.findByRole("dialog", { name: "Comments" });
  within(list).getByText("Original lines unavailable or changed.");
  expect(list.textContent).toContain("1  earlier one\n2  new two");
  await user.click(within(list).getByRole("button", { name: "Edit comment: Check this pair" }));
  await user.click(within(panel).getByRole("button", { name: "Cancel" }));
  await user.click(within(panel).getByRole("button", { name: "Show the comments" }));
  await user.click(await screen.findByRole("button", { name: "Remove the comment" }));
  await user.keyboard("{Escape}");
  await user.click(within(panel).getByRole("button", { name: "Undo" }));
  expect(comments.waiting()[0]?.code).toBe("earlier one\nnew two");
});

test("extending a saved comment keeps its words and replaces just that comment", async () => {
  const { user, show } = await startWithEdits();
  const { file } = await show();
  const button = (name: string) => within(file).getByRole("button", { name });
  await user.click(button("Comment on line 1"));
  await user.keyboard("Use both{Enter}");
  await user.click(button("Change the comment: Use both"));
  fireEvent.click(button("Comment on line 2"), { shiftKey: true });
  await user.click(button("Save"));
  expect(new SessionComments("s1").waiting()).toMatchObject([
    { startLine: 1, line: 2, code: "new one\nnew two", text: "Use both" },
  ]);
});

test("a folded diff still matches its comment and the location opens the file", async () => {
  const { user, show } = await startWithEdits();
  const { panel, file } = await show();
  const button = (name: string) => within(panel).getByRole("button", { name });
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Check this{Enter}");
  await user.click(button("Collapse all"));
  expect(within(file).queryByText("Check this")).toBeNull();
  expect(within(panel).queryByText(/Some original lines/)).toBeNull();
  await user.click(button("Show the comments"));
  const list = within(await screen.findByRole("dialog", { name: "Comments" }));
  expect(list.queryByText(/Original lines unavailable/)).toBeNull();
  await user.click(list.getByRole("button", { name: "src/a.ts, line 1" }));
  await within(file).findByText("Check this");
  expect(within(panel).queryByRole("textbox", { name: "Comment" })).toBeNull();
});

test("Changes can quote a Files passage without reporting a mismatch", async () => {
  const { user, show } = await startWithEdits();
  const comments = commentsOf("s1");
  comments.open("fee.ts", { origin: "file", side: "new", line: 5, code: "fee", at: "5" });
  comments.write("Check rates");
  comments.save();
  const { panel } = await show();
  await user.click(within(panel).getByRole("button", { name: "Show the comments" }));
  await user.click(await screen.findByRole("button", { name: "fee.ts, line 5" }));
  within(panel).getByText("5 fee");
  expect(within(panel).queryByText(/Original lines unavailable/)).toBeNull();
  await user.click(within(panel).getByRole("button", { name: "Quote" }));
  screen.getByRole("group", { name: "Words from fee.ts:5" });
});

test("Files can edit a diff comment without reporting a mismatch", async () => {
  const { user, show } = await startWithEdits();
  const { file } = await show();
  await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Keep this{Enter}");
  await act(async () => showToolsTab("files"));
  await user.click(await screen.findByRole("button", { name: "Show the comments" }));
  await user.click(await screen.findByRole("button", { name: "Edit comment: Keep this" }));
  screen.getByText("1 new one");
  expect(screen.queryByText(/Original lines unavailable/)).toBeNull();
});
