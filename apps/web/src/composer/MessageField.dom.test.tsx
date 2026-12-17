import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { SessionsCommandsResult } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openSession, startApp } from "../test/agents";
import { newSessionView, renderApp } from "../test/app";
import { needing, project, session } from "../test/sessions";
import { agentItem, userItem } from "../test/timeline";
import { focusComposer, registerComposer, resetComposerFocus } from "./focus";
import { quotedReply } from "./quote";

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");

describe("a pasted key", () => {
  const key = "sk-or-v1-" + "0123456789abcdef".repeat(3) + "WXYZ";
  const dialog = () => screen.findByRole("dialog", { name: "That looks like a key" });

  function paste(text: string) {
    return fireEvent.paste(field(), {
      clipboardData: { files: [], getData: (type: string) => (type === "text/plain" ? text : "") },
    });
  }

  async function start() {
    const app = startApp({ sessions: [session("a")] });
    await openSession();
    fireEvent.change(field(), { target: { value: "use  now" } });
    field().setSelectionRange(4, 4);
    return app;
  }

  test("only a lone key asks; storing it saves a project secret and puts $NAME where the paste went, and Paste as is puts it in unchanged", async () => {
    const { source, user } = await start();
    const store = vi.spyOn(source, "setProjectSecret");
    for (const text of [`${key}\n${key}`, `export KEY=${key}`, "hello world"]) {
      expect(paste(text)).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(paste(`  ${key}\n`)).toBe(false);
    const shown = await dialog();
    expect(within(shown).getByLabelText("Key").textContent).toBe("sk-or-••••••••WXYZ");
    expect(shown.textContent).not.toContain(key.slice(6, -4));
    expect(within(shown).getByLabelText("Variable name")).toHaveProperty(
      "value",
      "OPENROUTER_API_KEY",
    );
    await user.click(within(shown).getByRole("button", { name: "Store as variable" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(store).toHaveBeenCalledExactlyOnceWith("p1", "OPENROUTER_API_KEY", key);
    expect(field().value).toBe("use $OPENROUTER_API_KEY now");
    expect(field().selectionStart).toBe("use $OPENROUTER_API_KEY".length);

    paste(` ${key}`);
    await user.click(within(await dialog()).getByRole("button", { name: "Paste as is" }));
    expect(field().value).toBe(`use $OPENROUTER_API_KEY ${key} now`);
    expect(store).toHaveBeenCalledOnce();
  });

  test("an edited name is checked and used, a name the project has says it will be replaced, and a failure stays in the dialog", async () => {
    const { source, user } = await start();
    await act(() => source.setProjectVariables("p1", [{ name: "MY_KEY", value: "old" }]));
    const store = vi.spyOn(source, "setProjectSecret");
    store.mockResolvedValueOnce(failed("The server refused it."));
    paste(key);
    const shown = await dialog();
    const name = within(shown).getByLabelText("Variable name");
    await user.clear(name);
    await user.type(name, "1BAD");
    expect(shown.textContent).toContain("A name starts with a letter or _");
    expect(within(shown).getByRole("button", { name: "Store as variable" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.clear(name);
    await user.type(name, "MY_KEY");
    expect(shown.textContent).toContain("MY_KEY is already set. Its saved value will be replaced.");
    await user.type(name, "{Enter}");
    expect((await within(shown).findByRole("alert")).textContent).toBe("The server refused it.");
    expect(screen.getByRole("dialog")).toBe(shown);
    expect(field().value).toBe("use  now");

    await user.type(name, "{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(store).toHaveBeenLastCalledWith("p1", "MY_KEY", key);
    expect(field().value).toBe("use $MY_KEY now");
  });

  test("in a new-session draft the key goes to the project picked for it", async () => {
    const source = createMockSource(
      { projects: [project("p2", "beta")], sessions: [] },
      { agent: { reply: () => [], followUp: () => [] } },
    );
    const { user } = renderApp({ source });
    const store = vi.spyOn(source, "setProjectSecret");
    await waitFor(() => expect(newSessionView()).toBeTruthy());
    paste(key);
    await user.click(within(await dialog()).getByRole("button", { name: "Store as variable" }));
    await waitFor(() => expect(field().value).toBe("$OPENROUTER_API_KEY"));
    expect(store).toHaveBeenCalledExactlyOnceWith("p2", "OPENROUTER_API_KEY", key);
  });
});

describe("the predicted reply", () => {
  const shown = () => screen.queryByTestId("prediction")?.textContent ?? null;
  const suggested = (id: string, suggestion: string) =>
    session(id, { state: "done", suggestion, lastActivity: 1 });
  const commands = (...names: string[]): Outcome<SessionsCommandsResult> =>
    ok({ known: true, commands: names.map((name) => ({ name, hint: null, description: null })) });

  test("each idle session shows its own suggestion with a Tab hint, and Tab, Right arrow or a click on the hint puts it in the field without sending", async () => {
    const { source, user } = startApp({
      sessions: [
        suggested("a", "Run the tests"),
        suggested("b", "Fix the build"),
        suggested("c", "Check lint"),
      ],
    });
    await openSession("a");
    expect(shown()).toBe("Run the testsTab");
    expect(field().placeholder).toBe("");
    expect(field().getAttribute("aria-description")).toBe(
      "Suggested: Run the tests. Tab puts it here.",
    );
    await openSession("b");
    expect(shown()).toBe("Fix the buildTab");

    await openSession("a");
    await user.click(field());
    await user.keyboard("{Tab}");
    expect(field().value).toBe("Run the tests");
    expect(field().selectionStart).toBe("Run the tests".length);
    expect(document.activeElement).toBe(field());
    expect(shown()).toBeNull();
    await user.keyboard(" again");
    expect(field().value).toBe("Run the tests again");

    await openSession("b");
    await user.click(screen.getByRole("button", { name: "Use the suggestion" }));
    expect(field().value).toBe("Fix the build");
    expect(document.activeElement).toBe(field());

    await openSession("c");
    await user.click(field());
    await user.keyboard("{ArrowRight}");
    expect(field().value).toBe("Check lint");
    expect(source.send).not.toHaveBeenCalled();
  });

  test("typing hides the suggestion and keeps Tab and Right arrow as usual, and Escape dismisses it for the turn", async () => {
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

    await user.keyboard("{Escape}");
    expect(shown()).toBeNull();
    expect(field().placeholder).toBe("Send a message");
    await user.keyboard("{Tab}");
    expect(field().value).toBe("");
  });

  test("no suggestion shows while a turn runs or a request waits, and with the commands menu open Tab picks the command", async () => {
    const { source, user } = startApp({
      sessions: [
        session("a", { state: "working", suggestion: "Run the tests" }),
        needing("b", "approval", undefined, { suggestion: "Run the tests" }),
        suggested("c", "Run the tests"),
      ],
    });
    vi.spyOn(source, "listCommands").mockResolvedValue(commands("review"));
    await openSession("a");
    expect(shown()).toBeNull();
    await openSession("b");
    expect(shown()).toBeNull();

    await openSession("c");
    fireEvent.change(field(), { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });
    field().focus();
    const list = await screen.findByRole("listbox", { name: "Commands" });
    await within(list).findAllByRole("option");
    await user.keyboard("{Tab}");
    expect(field().value).toBe("/review ");
  });
});

describe("quote reply", () => {
  async function setup() {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [session("a"), session("b")],
      timelines: { a: [userItem(1, "First\nSecond"), agentItem(2, "A **small** example.")] },
    });
    const send = vi.spyOn(source, "send");
    const { user } = renderApp({ source });
    await openSession("a");
    const reply = () =>
      within(screen.getByRole("article", { name: "You" })).getByRole("button", {
        name: "Quote reply",
      });
    return { send, user, reply };
  }

  test("quote reply keeps the typed text, focuses the field, comes back separately after a failed delivery, and sends a Markdown quote", async () => {
    expect(quotedReply("one\r\n\r\ntwo", "yes")).toBe("> one\n> \n> two\n\nyes");
    const { send, user, reply } = await setup();
    await user.type(field(), "My reply");
    await user.click(reply());
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe("My reply");
    expect(screen.getByRole("group", { name: "Quoted message" }).textContent).toBe("First\nSecond");
    expect(send).not.toHaveBeenCalled();

    send.mockResolvedValueOnce(failed("Try later", "busy"));
    await user.keyboard("{Enter}");
    await screen.findByText("Try later");
    expect(field().value).toBe("My reply");
    expect(screen.getByRole("group", { name: "Quoted message" }).textContent).toBe("First\nSecond");

    await user.click(field());
    await user.keyboard("{Enter}");
    expect(send).toHaveBeenLastCalledWith("a", "> First\n> Second\n\nMy reply", "start");
    await waitFor(() =>
      expect(
        screen.getAllByRole("article", { name: "You" })[1]?.querySelector("blockquote")
          ?.textContent,
      ).toContain("Second"),
    );
    expect(screen.queryByRole("button", { name: "Remove quote" })).toBeNull();
  });

  test("selection quotes only the excerpt and removal keeps the draft across navigation", async () => {
    const { user, send } = await setup();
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
});

describe("focus asked for before the composer is drawn", () => {
  afterEach(() => {
    resetComposerFocus();
    document.body.replaceChildren();
  });

  function element<K extends keyof HTMLElementTagNameMap>(tag: K) {
    return document.body.appendChild(document.createElement(tag));
  }

  test("goes to the composer from the element that asked", () => {
    const opener = element("button");
    opener.focus();
    focusComposer("a");
    const composer = element("textarea");
    registerComposer("a", composer);
    expect(document.activeElement).toBe(composer);
  });

  test("leaves focus where the person has since put it", () => {
    const opener = element("button");
    opener.focus();
    focusComposer("a");
    opener.remove();
    const search = element("input");
    search.focus();
    const composer = element("textarea");
    registerComposer("a", composer);
    expect(document.activeElement).toBe(search);
    registerComposer("a", null);
    registerComposer("a", composer);
    expect(document.activeElement).toBe(search);
  });
});
