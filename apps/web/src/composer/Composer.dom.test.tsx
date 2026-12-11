import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { renderApp } from "../test/app";
import { requestOf } from "../test/requests";
import { needing, openItem, project, session } from "../test/sessions";
import { appFailures, failed, ok } from "../sessions/project-actions";
import { getDraft } from "./drafts";

/** An agent that answers nothing, so a session stays working until a test changes it. */
const quietAgent: MockOptions = { agent: { reply: () => [], followUp: () => [] } };

function start(sessions: Session[] = [session("a", { title: "Alpha" })], options = quietAgent) {
  const source = createMockSource({ projects: [project("p1")], sessions }, options);
  return { ...renderApp({ source }), source };
}

async function open(id = "a") {
  await act(async () => {
    showView({ kind: "session", id });
    await Promise.resolve();
  });
}

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const sendButton = () => screen.queryByRole("button", { name: "Send" });
const stopButton = () => screen.queryByRole("button", { name: "Stop" });
const userMessages = () =>
  within(screen.getByRole("region", { name: "Conversation" }))
    .queryAllByRole("article", { name: "You" })
    .map((article) => article.textContent);

describe("the composer", () => {
  test("is a text field labelled Message, with its placeholder", async () => {
    start();
    await open();
    expect(field().tagName).toBe("TEXTAREA");
    expect(field().placeholder).toBe("Send a message");
  });

  test("Enter sends the text trimmed; the field empties at once and keeps focus", async () => {
    const { user, source } = start();
    const send = vi.spyOn(source, "send");
    await open();
    await user.click(field());
    await user.keyboard("  Hello{Shift>}{Enter}{/Shift}there {Shift>}{Enter}{/Shift}");
    expect(field().value).toBe("  Hello\nthere \n");
    await user.keyboard("{Enter}");
    expect(send).toHaveBeenCalledWith("a", "Hello\nthere");
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
    // The message appears when the source reports it, with its line break drawn as one.
    await waitFor(() => expect(userMessages()).toHaveLength(1));
    const message = screen.getByRole("article", { name: "You" });
    expect(message.textContent).toBe("Hellothere");
    expect(message.querySelector("br")).not.toBeNull();
  });

  test("Shift+Enter starts a new line and sends nothing", async () => {
    const { user, source } = start();
    const send = vi.spyOn(source, "send");
    await open();
    await user.click(field());
    await user.keyboard("a{Shift>}{Enter}{/Shift}b");
    expect(field().value).toBe("a\nb");
    expect(send).not.toHaveBeenCalled();
  });

  test("Enter while an input method composes text sends nothing", async () => {
    const { user, source } = start();
    const send = vi.spyOn(source, "send");
    await open();
    await user.type(field(), "かな");
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 });
    expect(send).not.toHaveBeenCalled();
    expect(field().value).toBe("かな");
  });

  test("an empty field, or one of spaces and line breaks, sends nothing and keeps its text", async () => {
    const { user, source } = start();
    const send = vi.spyOn(source, "send");
    await open();
    await user.click(field());
    await user.keyboard("{Enter}");
    await user.keyboard("  {Shift>}{Enter}{/Shift} ");
    await user.keyboard("{Enter}");
    expect(send).not.toHaveBeenCalled();
    expect(field().value).toBe("  \n ");
  });

  test("Send shows only with text, and only while sending is possible", async () => {
    const { user, source } = start([session("a", { state: "done" })]);
    await open();
    expect(sendButton()).toBeNull();
    expect(stopButton()).toBeNull();
    await user.type(field(), "  ");
    expect(sendButton()).toBeNull();
    await user.type(field(), "Hi");
    expect(sendButton()).not.toBeNull();
    for (const state of ["idle", "stopped", "error"] as const) {
      act(() => source.put({ sessions: [session("a", { state })] }));
      expect(sendButton()).not.toBeNull();
    }
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(sendButton()).toBeNull();
  });

  test("the Send button sends, and focus stays in the field", async () => {
    const { user, source } = start();
    const send = vi.spyOn(source, "send");
    await open();
    await user.type(field(), "By click");
    await user.click(sendButton()!);
    expect(send).toHaveBeenCalledWith("a", "By click");
    expect(document.activeElement).toBe(field());
  });

  test("Stop shows while working and while needing you, and stops the agent", async () => {
    const { user, source } = start([needing("a")]);
    const stop = vi.spyOn(source, "stop");
    await open();
    expect(sendButton()).toBeNull();
    expect(stopButton()).not.toBeNull();
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    await user.click(stopButton()!);
    expect(stop).toHaveBeenCalledWith("a");
    expect(stopButton()).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  test("while sending is not possible, the field takes text and Enter does nothing", async () => {
    const { user, source } = start([session("a", { state: "working" })]);
    const send = vi.spyOn(source, "send");
    await open();
    await user.type(field(), "Later{Enter}");
    expect(send).not.toHaveBeenCalled();
    expect(field().value).toBe("Later");
  });

  test("what was typed and not sent comes back per session", async () => {
    const { user } = start([session("a"), session("b")]);
    await open("a");
    await user.type(field(), "For a");
    await open("b");
    expect(field().value).toBe("");
    await user.type(field(), "For b");
    await open("a");
    expect(field().value).toBe("For a");
    await open("b");
    expect(field().value).toBe("For b");
  });

  test("a draft is dropped when its session is removed from the source", async () => {
    const { user, source } = start([session("a"), session("b")]);
    await open("a");
    await user.type(field(), "Unsent");
    expect(getDraft("a")).toBe("Unsent");
    act(() => source.remove({ sessions: ["a"] }));
    expect(getDraft("a")).toBe("");
  });

  test("a request arriving while the user types leaves the text and the focus", async () => {
    const { user, source } = start([session("a", { state: "working" })]);
    await open();
    await user.type(field(), "Still typing");
    source.write("a", openItem(requestOf("approval", "a-r")));
    act(() => source.put({ sessions: [needing("a")] }));
    expect(await screen.findByRole("region", { name: "Run a command" })).toBeTruthy();
    expect(field().value).toBe("Still typing");
    expect(document.activeElement).toBe(field());
  });
});

describe("focus when a session opens", () => {
  test("from the command palette, focus goes to its composer", async () => {
    const { user } = start([session("a", { title: "Alpha" })]);
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
    await user.keyboard("Alpha");
    await user.click(await within(dialog).findByRole("option", { name: /Alpha/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  test("the palette's hand-over holds for that close only; settings later returns to the row", async () => {
    const { user } = start([session("a", { title: "Alpha" })]);
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    const search = within(palette).getByRole("combobox", { name: "Search commands and sessions" });
    await waitFor(() => expect(document.activeElement).toBe(search));
    await user.keyboard("Alpha");
    await user.click(await within(palette).findByRole("option", { name: /Alpha/ }));
    await waitFor(() => expect(document.activeElement).toBe(field()));

    const row = screen.getByRole("button", { name: /^Alpha,/ });
    await user.click(row);
    expect(document.activeElement).toBe(row);
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  test("from the sidebar, focus stays on the row", async () => {
    const { user } = start([session("a", { title: "Alpha" })]);
    const row = screen.getByRole("button", { name: /^Alpha,/ });
    await user.click(row);
    expect(field()).toBeTruthy();
    expect(document.activeElement).toBe(row);
  });
});

describe("following", () => {
  test("sending takes the timeline to its end, and it follows", async () => {
    const { user, source } = start([session("a", { state: "done" })]);
    await open();
    const region = screen.getByRole("region", { name: "Conversation" });
    const sizes = { scrollHeight: 2000, clientHeight: 500 };
    let top = 0;
    Object.defineProperties(region, {
      scrollHeight: { configurable: true, get: () => sizes.scrollHeight },
      clientHeight: { configurable: true, get: () => sizes.clientHeight },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, sizes.scrollHeight - sizes.clientHeight));
        },
      },
    });
    region.scrollTop = 1500;
    fireEvent.scroll(region);
    fireEvent.wheel(region, { deltaY: -100 });
    region.scrollTop = 300;
    fireEvent.scroll(region);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

    await user.type(field(), "Go{Enter}");
    expect(region.scrollTop).toBe(1500);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    sizes.scrollHeight = 2400;
    act(() => {
      source.write("a", { id: "late", kind: "user", text: "More", time: Date.now() });
    });
    await waitFor(() => expect(region.scrollTop).toBe(1900));
  });
});

describe("Stop the agent", () => {
  async function paletteTitles(user: ReturnType<typeof renderApp>["user"]) {
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
    const titles = within(dialog)
      .getAllByRole("option")
      .map((option) => option.textContent);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    return titles;
  }

  test("is in the palette only while the open session works or needs you, and stops it", async () => {
    const { user, source } = start([session("a", { state: "idle" })]);
    expect(await paletteTitles(user)).not.toContain("Stop the agent");
    await open();
    expect(await paletteTitles(user)).not.toContain("Stop the agent");
    act(() => source.put({ sessions: [needing("a")] }));
    expect(await paletteTitles(user)).toContain("Stop the agent");
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));

    const stop = vi.spyOn(source, "stop");
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
    await user.keyboard("stop agent");
    await user.click(within(dialog).getByRole("option", { name: "Stop the agent" }));
    expect(stop).toHaveBeenCalledWith("a");
    await waitFor(() =>
      expect(source.getState()!.sessions.find((entry) => entry.id === "a")?.state).toBe("stopped"),
    );
  });
});

describe("a failed send or stop", () => {
  const busy = "The session is busy with another turn";
  const failureLine = () => screen.queryByText(busy);

  function failingSend(source: ReturnType<typeof start>["source"]) {
    let fail = () => {};
    vi.spyOn(source, "send").mockImplementation(
      () =>
        new Promise((resolve) => {
          fail = () => resolve(failed(busy, "busy"));
        }),
    );
    return () => act(async () => fail());
  }

  test("shows the message below the field, politely announced, and puts the text back", async () => {
    const { user, source } = start();
    const fail = failingSend(source);
    await open();
    await user.click(field());
    await user.keyboard("Hello{Enter}");
    expect(field().value).toBe("");
    await fail();
    const line = failureLine()!;
    expect(line.className).toContain("text-error");
    expect(line.className).toContain("text-small");
    expect(line.closest('[aria-live="polite"]')).not.toBeNull();
    expect(field().value).toBe("Hello");
    expect(getDraft("a")).toBe("Hello");
  });

  test("leaves the text the user typed since, and goes when the user types", async () => {
    const { user, source } = start();
    const fail = failingSend(source);
    await open();
    await user.click(field());
    await user.keyboard("Hello{Enter}");
    await user.keyboard("Other");
    await fail();
    expect(failureLine()).not.toBeNull();
    expect(field().value).toBe("Other");
    await user.keyboard("!");
    expect(failureLine()).toBeNull();
  });

  test("goes when the user sends again", async () => {
    const { user, source } = start();
    const fail = failingSend(source);
    await open();
    await user.click(field());
    await user.keyboard("Hello{Enter}");
    await fail();
    expect(failureLine()).not.toBeNull();
    vi.spyOn(source, "send").mockResolvedValue(ok(undefined));
    await user.keyboard("{Enter}");
    expect(failureLine()).toBeNull();
  });

  test("a failed stop shows its message on the same line", async () => {
    const { user, source } = start([session("a", { state: "working" })]);
    vi.spyOn(source, "stop").mockResolvedValue(failed(appFailures.not_connected));
    await open();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    const line = await screen.findByText(appFailures.not_connected);
    expect(line.closest('[aria-live="polite"]')).not.toBeNull();
  });
});
