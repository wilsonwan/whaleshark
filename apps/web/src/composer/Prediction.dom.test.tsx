import { fireEvent, screen, within } from "@testing-library/react";
import type { SessionsCommandsResult } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { ok, type Outcome } from "../sessions/project-actions";
import { openSession, startApp } from "../test/agents";
import { needing, session } from "../test/sessions";

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const shown = () => screen.queryByTestId("prediction")?.textContent ?? null;
const useButton = () => screen.queryByRole("button", { name: "Use the suggestion" });
const suggested = (id: string, suggestion: string) =>
  session(id, { state: "done", suggestion, lastActivity: 1 });
const commands = (...names: string[]): Outcome<SessionsCommandsResult> =>
  ok({ known: true, commands: names.map((name) => ({ name, hint: null, description: null })) });

test("an idle session's suggestion shows in the empty field with a Tab hint, and each session shows its own", async () => {
  startApp({ sessions: [suggested("a", "Run the tests"), suggested("b", "Fix the build")] });
  await openSession("a");
  expect(shown()).toBe("Run the testsTab");
  expect(field().placeholder).toBe("");
  expect(field().getAttribute("aria-description")).toBe(
    "Suggested: Run the tests. Tab puts it here.",
  );
  await openSession("b");
  expect(shown()).toBe("Fix the buildTab");
});

test("Tab puts the suggestion in the field as editable text with the caret at its end, and sends nothing", async () => {
  const { source, user } = startApp({ sessions: [suggested("a", "Run the tests")] });
  await openSession();
  await user.click(field());
  await user.keyboard("{Tab}");
  expect(field().value).toBe("Run the tests");
  expect(field().selectionStart).toBe("Run the tests".length);
  expect(document.activeElement).toBe(field());
  expect(shown()).toBeNull();
  expect(source.send).not.toHaveBeenCalled();
  await user.keyboard(" again");
  expect(field().value).toBe("Run the tests again");
});

test("Right arrow accepts too, and so does a click on the Tab hint", async () => {
  const { source, user } = startApp({
    sessions: [suggested("a", "Run the tests"), suggested("b", "Fix the build")],
  });
  await openSession("a");
  await user.click(field());
  await user.keyboard("{ArrowRight}");
  expect(field().value).toBe("Run the tests");
  await openSession("b");
  await user.click(useButton()!);
  expect(field().value).toBe("Fix the build");
  expect(document.activeElement).toBe(field());
  expect(source.send).not.toHaveBeenCalled();
});

test("Escape dismisses the suggestion for that turn, and the field stays empty", async () => {
  const { user } = startApp({ sessions: [suggested("e", "Run the tests")] });
  await openSession("e");
  await user.click(field());
  await user.keyboard("{Escape}");
  expect(shown()).toBeNull();
  expect(field().placeholder).toBe("Send a message");
  await user.keyboard("{Tab}");
  expect(field().value).toBe("");
});

test("typing hides the suggestion, and with a draft Tab and Right arrow keep their usual behaviour", async () => {
  const { user } = startApp({ sessions: [suggested("a", "Run the tests")] });
  await openSession();
  await user.click(field());
  await user.keyboard("x");
  expect(shown()).toBeNull();
  expect(fireEvent.keyDown(field(), { key: "Tab" })).toBe(true);
  expect(fireEvent.keyDown(field(), { key: "ArrowRight" })).toBe(true);
  expect(field().value).toBe("x");
  await user.keyboard("{Backspace}");
  expect(field().value).toBe("");
  await vi.waitFor(() => expect(shown()).toBe("Run the testsTab"));
});

test("with the commands menu open, Tab picks the command as before", async () => {
  const { source, user } = startApp({ sessions: [suggested("a", "Run the tests")] });
  vi.spyOn(source, "listCommands").mockResolvedValue(commands("review"));
  await openSession();
  fireEvent.change(field(), { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });
  field().focus();
  const list = await screen.findByRole("listbox", { name: "Commands" });
  await within(list).findAllByRole("option");
  await user.keyboard("{Tab}");
  expect(field().value).toBe("/review ");
});

test("no suggestion shows while a turn runs or a request waits", async () => {
  startApp({
    sessions: [
      session("a", { state: "working", suggestion: "Run the tests" }),
      needing("b", "approval", undefined, { suggestion: "Run the tests" }),
    ],
  });
  await openSession("a");
  expect(shown()).toBeNull();
  await openSession("b");
  expect(shown()).toBeNull();
});
