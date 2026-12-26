import { screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { startWithEdits } from "../test/git";
import { commentsOf } from "./comments";
import { resetComments } from "./index";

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
      "src/a.ts, removed line 1\n> old one\n\nKeep this",
      "src/a.ts, line 1\n> new one\n\nName it well",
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

test("a comment that could not be sent stays with the reason, and what is typed or waits is there again after the page was left or the app closed", async () => {
  const { user, send, show, leave } = await startWithEdits("working");
  const { panel, file } = await show();
  await user.click(within(panel).getByRole("button", { name: "Side by side" }));
  await user.click(within(file).getByRole("button", { name: "Comment on line 2" }));
  await user.keyboard("Half a tho");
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
