import { failed } from "../sessions/project-actions";
import { fireEvent, screen, within, waitFor } from "@testing-library/react";
import { test, expect, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { createMockSource } from "../sessions/mock";
import { openSession } from "../test/git";
import { session, project } from "../test/sessions";
import { userItem, agentItem } from "../test/timeline";
import { quotedReply } from "./quote";

async function setup() {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("a"), session("b")],
    timelines: { a: [userItem(1, "First\nSecond"), agentItem(2, "A **small** example.")] },
  });
  const send = vi.spyOn(source, "send");
  const { user } = renderApp({ source });
  await openSession("a");
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const reply = () =>
    within(screen.getByRole("article", { name: "You" })).getByRole("button", {
      name: "Quote reply",
    });
  return { send, user, field, reply };
}

test("quote reply preserves existing text, focuses the field and sends a Markdown quote", async () => {
  const { send, user, field, reply } = await setup();
  await user.type(field(), "My reply");
  await user.click(reply());
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe("My reply");
  expect(screen.getByRole("group", { name: "Quoted message" }).textContent).toBe("First\nSecond");
  expect(send).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  expect(send).toHaveBeenCalledWith("a", "> First\n> Second\n\nMy reply", "start");
  await waitFor(() =>
    expect(
      screen.getAllByRole("article", { name: "You" })[1]?.querySelector("blockquote")?.textContent,
    ).toContain("Second"),
  );
  expect(screen.queryByRole("button", { name: "Remove quote" })).toBeNull();
});
test("selection quotes only the excerpt and removal keeps the draft across navigation", async () => {
  const { user, field, send } = await setup();
  await user.type(field(), "My draft");
  const part = screen.getByText("small");
  const range = document.createRange();
  range.selectNodeContents(part);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.pointerUp(part, { button: 0 });
  expect(screen.getByRole("group", { name: "Quoted message" }).textContent).toBe("small");
  selection.removeAllRanges();
  await openSession("b");
  expect(screen.queryByRole("group", { name: "Quoted message" })).toBeNull();
  await openSession("a");
  await user.click(screen.getByRole("button", { name: "Remove quote" }));
  expect(field().value).toBe("My draft");
  expect(screen.queryByRole("group", { name: "Quoted message" })).toBeNull();
  expect(send).not.toHaveBeenCalled();
});
test("blank lines stay inside the quotation", () => {
  expect(quotedReply("one\r\n\r\ntwo", "yes")).toBe("> one\n> \n> two\n\nyes");
});

test("failed delivery restores the quote separately from the reply", async () => {
  const { user, field, send, reply } = await setup();
  send.mockResolvedValueOnce(failed("Try later", "busy"));
  await user.click(reply());
  await user.type(field(), "Reply{Enter}");
  await screen.findByText("Try later");
  expect(field().value).toBe("Reply");
  expect(screen.getByRole("group", { name: "Quoted message" }).textContent).toBe("First\nSecond");
});
