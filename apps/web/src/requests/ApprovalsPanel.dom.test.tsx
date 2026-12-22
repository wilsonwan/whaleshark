import { placeNative } from "../shell/place-native";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi, onTestFinished } from "vite-plus/test";
import type { FileChange } from "../diff/model";
import { currentView, getHistory, goBack, showView } from "../history/history";
import { toggleSidebar } from "../layout/layout";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { errorCode } from "@whaleshark/protocol";
import { renderApp } from "../test/app";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import { minute, needing, openItem, project, session, T0 } from "../test/sessions";
import type { Outcome } from "../sessions/project-actions";
import { approvalChoices, requestClosedText, type Request } from "./model";

const quietAgent: MockOptions = { agent: { reply: () => [], followUp: () => [] } };

const requests = new WeakMap<Session, Request>();

const asking = (request: Request, id = "a", at = T0 - minute) => {
  const entry = needing(id, request.kind, at, {}, request);
  requests.set(entry, request);
  return entry;
};

function start(sessions: Session[]) {
  const timelines = Object.fromEntries(
    sessions.flatMap((entry) => {
      const request = requests.get(entry);
      return request ? [[entry.id, [openItem(request)]]] : [];
    }),
  );
  const source = createMockSource({ projects: [project("p1")], sessions, timelines }, quietAgent);
  return { ...renderApp({ source }), source };
}

function ask(source: ReturnType<typeof start>["source"], entry: Session) {
  const request = requests.get(entry);
  if (request) source.write(entry.id, openItem(request));
  act(() => source.put({ sessions: [entry] }));
}

const loading = () => screen.queryByText("Loading the request…");

async function open(id = "a") {
  await act(async () => {
    showView({ kind: "session", id });
    await Promise.resolve();
  });
  await waitFor(() => expect(loading()).toBeNull());
}

const panel = (name: string) => screen.getByRole("region", { name });
const queryPanel = () =>
  document.querySelector<HTMLElement>("section[aria-labelledby]:has(h2)") ?? null;
const buttonNames = (element: HTMLElement) =>
  within(element)
    .getAllByRole("button")
    .map((button) => button.textContent);

function holdAnswers(source: ReturnType<typeof start>["source"]) {
  const real = source.answer.bind(source);
  const held: Array<() => Promise<void>> = [];
  const spy = vi.spyOn(source, "answer").mockImplementation(
    (session, request, answer) =>
      new Promise<Outcome<void>>((resolve) => {
        held.push(() => real(session, request, answer).then(resolve));
      }),
  );
  return {
    spy,
    release: () =>
      act(async () => {
        await Promise.all(held.splice(0).map((go) => go()));
      }),
  };
}

describe("the panel", () => {
  test("shows only while the session needs you, between the timeline and the composer", async () => {
    const { source } = start([session("a", { state: "working" })]);
    await open();
    expect(queryPanel()).toBeNull();
    const composer = screen.getByRole("textbox", { name: "Message" });
    composer.focus();
    ask(source, asking(approvalRequest()));
    const region = await screen.findByRole("region", { name: "Run a command" });
    expect(document.activeElement).toBe(composer);
    const view = document.querySelector('[data-view="session"]')!;
    const order = [
      screen.getByRole("region", { name: "Conversation" }),
      region,
      screen.getByRole("textbox", { name: "Message" }),
    ];
    for (const [index, element] of order.slice(1).entries()) {
      expect(
        order[index]!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(view.contains(region)).toBe(true);
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(queryPanel()).toBeNull();
  });
});

describe("an approval", () => {
  test("shows the command after the title and before a long reason, with all three scrolling apart from choices", async () => {
    const title = "Run " + "command".repeat(300);
    const reason = "Build " + "output".repeat(1_000);
    start([asking(approvalRequest("r1", { title, reason }))]);
    await open();
    const region = panel(title);
    const details = within(region.querySelector<HTMLElement>("[data-panel-body]")!);
    expect(details.getByText("Approval").classList.contains("sr-only")).toBe(false);
    const heading = details.getByRole("heading", { name: title });
    const command = details.getByText("pnpm test");
    const explanation = details.getByText(reason);
    expect(
      heading.compareDocumentPosition(command) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      command.compareDocumentPosition(explanation) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(details.queryByRole("button", { name: "Approve once" })).toBeNull();
    expect(within(region).getByRole("button", { name: "Approve once" })).toBeTruthy();
  });

  test("shows its command in full, and a button per choice in order, the first that allows primary, each sending its own choice", async () => {
    const command = `${"x".repeat(10_000)}\nsecond line`;
    const choices = approvalChoices([
      { id: "no", label: "Deny", allows: false },
      { id: "yes", label: "Approve once", allows: true },
      { id: "always", label: "Approve for session", allows: true },
    ]);
    const { user, source } = start([
      asking(approvalRequest("r1", { subject: { kind: "command", command }, choices })),
    ]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = panel("Run a command");
    expect(region.querySelector("pre")?.textContent).toBe(command);
    expect(buttonNames(region)).toEqual(["Deny", "Approve once", "Approve for session"]);
    const approve = within(region).getByRole("button", { name: "Approve once" });
    expect(approve.className).toContain("bg-btn-primary");
    expect(within(region).getByRole("button", { name: "Deny" }).className).not.toContain(
      "bg-btn-primary",
    );
    await user.click(within(region).getByRole("button", { name: "Approve for session" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "approval", choice: "always" });
  });

  test("shows file changes as diffs, every line of each file", async () => {
    const lines = Array.from({ length: 40 }, (_, index) => ({
      kind: "added" as const,
      text: `line ${index}`,
    }));
    const changes: FileChange[] = [
      {
        change: "modified",
        path: "a.ts",
        binary: false,
        hunks: [{ oldStart: 1, newStart: 1, lines: lines.slice(0, 30) }],
      },
      {
        change: "added",
        path: "b.ts",
        binary: false,
        hunks: [{ oldStart: 0, newStart: 1, lines }],
      },
    ];
    start([
      asking(approvalRequest("r1", { title: "Edit 2 files", subject: { kind: "edit", changes } })),
    ]);
    await open();
    const region = panel("Edit 2 files");
    const first = within(region).getByRole("region", { name: "Diff of a.ts" });
    expect(first.querySelectorAll("[data-line]")).toHaveLength(30);
    const second = within(region).getByRole("region", { name: "Diff of b.ts" });
    expect(second.querySelectorAll("[data-line]")).toHaveLength(40);
    expect(within(region).queryByText(/lines not shown/)).toBeNull();
    expect(buttonNames(region).slice(-3)).toEqual(["Approve once", "Approve for session", "Deny"]);
  });

  test("keeps the reason before another tool's name and input", async () => {
    start([
      asking(
        approvalRequest("r1", {
          title: "Use a tool",
          reason: "Check the page",
          subject: { kind: "tool", name: "browser_navigate", input: '{ "url": "https://x" }' },
        }),
      ),
    ]);
    await open();
    const region = panel("Use a tool");
    const reason = within(region).getByText("Check the page");
    const tool = within(region).getByText("browser_navigate");
    expect(reason.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(region.querySelector("pre")?.textContent).toBe('{ "url": "https://x" }');
  });
});

describe("hidden characters", () => {
  const marked = () =>
    [...queryPanel()!.querySelectorAll<HTMLElement>("[data-hidden-character]")].map(
      (mark) => mark.dataset.hiddenCharacter,
    );
  const name = (code: number) => `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;

  test.each([0x202e])(
    "U+%i is marked in each field of an approval, a trust request that shows its folder in the code font with why, Trust and Don't trust, and a secret request, whose label stays plain",
    async (code) => {
      const hidden = String.fromCodePoint(code);
      const subject = { kind: "command", command: `cat a${hidden}b` } as const;
      start([asking(approvalRequest("r1", { subject }))]);
      await open();
      expect(marked()).toEqual([name(code)]);
      cleanup();
      const folder = `/code/a${hidden}b\u200b`;
      const trust = start([asking({ ...trustRequest(), folder })]);
      const answer = vi.spyOn(trust.source, "answer");
      await open();
      expect(marked()).toEqual([name(code), "U+200B"]);
      const trustRegion = panel("Trust this folder?");
      expect(trustRegion.querySelector("p.font-code")!.textContent).toBe(folder);
      expect(
        within(trustRegion).getByText("Its scripts run only in a trusted folder."),
      ).toBeTruthy();
      expect(buttonNames(trustRegion)).toEqual(["Trust", "Don't trust"]);
      const trustButton = within(trustRegion).getByRole("button", { name: "Trust" });
      expect(trustButton.className).toContain("bg-btn-primary");
      await trust.user.click(trustButton);
      expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "trust", trusted: true });
      cleanup();
      const what = `**key**${hidden}`;
      start([asking({ ...secretRequest(), what, why: "Why\u200b" })]);
      await open();
      const region = panel("Secret requested");
      expect(within(region).getByLabelText(what)).toBeTruthy();
      expect(marked()).toEqual([name(code), "U+200B"]);
      expect(region.querySelector("strong")).toBeNull();
    },
  );
});

describe("a question", () => {
  test("shows each question with its header, text and options, named by its text, and Dismiss sends a dismissal", async () => {
    const { user, source } = start([asking(questionRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = panel("The agent has questions");
    expect(within(region).getByText("Scope")).toBeTruthy();
    const radios = within(region).getByRole("radiogroup", { name: "Which part first?" });
    expect(within(radios).getAllByRole("radio")).toHaveLength(2);
    expect(within(region).getByText("The reconnect loop.")).toBeTruthy();
    const checks = within(region).getByRole("group", { name: "Which checks?" });
    expect(within(checks).getAllByRole("checkbox")).toHaveLength(2);
    expect(within(region).getAllByRole("textbox", { name: "Your answer" })).toHaveLength(1);
    expect(buttonNames(region)).toEqual(["Send answer", "Dismiss"]);
    await user.click(within(region).getByRole("button", { name: "Dismiss" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "question", answers: null });
  });

  test("Send answer is enabled only when every question is answered, and sends the answers", async () => {
    const { user, source } = start([asking(questionRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = panel("The agent has questions");
    const send = within(region).getByRole("button", { name: "Send answer" });
    expect(send.getAttribute("aria-disabled") ?? String(send.hasAttribute("disabled"))).toBe(
      "true",
    );
    await user.click(within(region).getByRole("textbox", { name: "Your answer" }));
    await user.paste("Ports first");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await user.click(within(region).getByRole("checkbox", { name: /Tests/ }));
    await user.click(within(region).getByRole("checkbox", { name: /Lint/ }));
    expect(send.getAttribute("aria-disabled")).not.toBe("true");
    await user.click(send);
    expect(answer).toHaveBeenCalledWith("a", "r1", {
      kind: "question",
      answers: [
        { chosen: [], written: "Ports first" },
        { chosen: ["Tests", "Lint"], written: null },
      ],
    });
  });
});

describe("a secret", () => {
  const field = () => screen.getByLabelText<HTMLInputElement>("API key for staging");
  const button = (name: string) => within(panel("Secret requested")).getByRole("button", { name });
  const editValue = (value: string) => fireEvent.change(field(), { target: { value } });
  const disabled = () => button("Provide").getAttribute("aria-disabled") === "true";
  const feedback = () => document.getElementById(field().getAttribute("aria-describedby")!)!;
  const cleared = (input: HTMLInputElement) => {
    expect(input.value === "").toBe(true);
    expect(input.type).toBe("password");
  };

  test("paste checks internal and trailing line breaks before insertion", async () => {
    start([asking(secretRequest())]);
    await open();
    const input = field();
    const insert = (value: string) => {
      expect(fireEvent.paste(input, { clipboardData: { getData: () => value } })).toBe(false);
    };
    for (const br of ["\n", "\r\n", "\r"]) {
      editValue("test-218");
      input.setSelectionRange(4, 5);
      insert("ab" + br + "cd");
      expect(input.value === "test-218").toBe(true);
      expect(feedback().textContent).toBe("A secret of several lines cannot be given here");
      insert(" 🐳 " + br + br);
      expect(input.value === "test 🐳 218").toBe(true);
      expect(feedback().textContent).toBe("The line break at the end was left out");
      editValue("edited");
      expect(feedback().textContent).toBe("");
    }
  });

  test("Provide clears and masks before sending, waits for the directory, and never stores the value", async () => {
    const writes = vi.spyOn(Storage.prototype, "setItem");
    onTestFinished(() => writes.mockRestore());
    const { source, user } = start([asking(secretRequest()), session("b")]);
    await open();
    const input = field();
    const invented = "  🐳 sample  ";
    editValue(invented);
    await user.click(button("Show"));
    const answer = vi
      .spyOn(source, "answer")
      .mockImplementation(async (_session, _request, given) => {
        cleared(input);
        expect(given.kind === "secret" && given.value === invented).toBe(true);
        return { ok: true, value: undefined };
      });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(answer.mock.calls.length).toBe(0);
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {
      await Promise.resolve();
    });
    cleared(input);
    cleared(field());
    expect(field().disabled).toBe(true);
    for (const name of ["Provide", "Decline", "Show"]) {
      expect(button(name).getAttribute("aria-disabled")).toBe("true");
      await user.click(button(name));
    }
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(answer.mock.calls.length).toBe(1);
    expect(
      JSON.stringify([
        localStorage,
        source.getState(),
        location.href,
        document.body.innerHTML,
      ]).includes(invented),
    ).toBe(false);
    await open("b");
    await open();
    cleared(field());
    expect(field().disabled).toBe(true);
    await user.click(button("Decline"));
    expect(answer.mock.calls.length).toBe(1);
    expect(JSON.stringify([writes.mock.calls, localStorage])).not.toContain(invented);
    ask(source, asking(secretRequest("r2")));
    await waitFor(() => expect(field().disabled).toBe(false));
    cleared(field());
  });

  test("a failed answer needs fresh input, and Decline still sends a refusal", async () => {
    const { source, user } = start([asking(secretRequest())]);
    await open();
    const message = "The server refused.";
    const answer = vi
      .spyOn(source, "answer")
      .mockResolvedValue({ ok: false, failure: { message } });
    editValue("temporary-218");
    await user.click(button("Show"));
    await user.dblClick(button("Provide"));
    expect(await screen.findByText(message)).toBeTruthy();
    cleared(field());
    expect(disabled()).toBe(true);
    expect(field().disabled).toBe(false);
    expect(button("Decline").getAttribute("aria-disabled")).not.toBe("true");
    expect(answer.mock.calls.length).toBe(1);
    editValue("replacement-218");
    expect(disabled()).toBe(false);
    await user.click(button("Decline"));
    expect(answer).toHaveBeenLastCalledWith("a", "r1", { kind: "secret", value: null });
  });

  test("shows what is asked and why in a password field that shows and hides, and Enter provides the value, which is then in no element", async () => {
    const { user, source } = start([asking(secretRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = panel("Secret requested");
    expect(within(region).queryByText("Secret")).toBeNull();
    expect(within(region).getByText("To read health checks.")).toBeTruthy();
    const input = within(region).getByLabelText<HTMLInputElement>("API key for staging");
    expect(input.type).toBe("password");
    expect(input.getAttribute("spellcheck")).toBe("false");
    expect(input.getAttribute("autocomplete")).toBe("off");
    await user.click(within(region).getByRole("button", { name: "Show" }));
    expect(input.type).toBe("text");
    await user.click(within(region).getByRole("button", { name: "Hide" }));
    expect(input.type).toBe("password");
    const provide = within(region).getByRole("button", { name: "Provide" });
    expect(provide.getAttribute("aria-disabled")).toBe("true");
    await user.click(input);
    await user.paste("hunter2-key");
    expect(provide.getAttribute("aria-disabled")).not.toBe("true");
    await user.type(input, "{Enter}");
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "secret", value: "hunter2-key" });
    expect(document.body.innerHTML).not.toContain("hunter2");
    for (const element of document.querySelectorAll("input, textarea")) {
      expect((element as HTMLInputElement).value).not.toContain("hunter2");
    }
    await waitFor(() => expect(queryPanel()).toBeNull());
    expect(document.body.innerHTML).not.toContain("hunter2");
    expect(JSON.stringify((await source.fetchTimeline("a")).items)).not.toContain("hunter2");
  });
});

describe("answering", () => {
  test("returning to an answer in flight cannot submit it twice", async () => {
    const { user, source } = start([asking(approvalRequest()), asking(trustRequest(), "b")]);
    const { spy, release } = holdAnswers(source);
    await open();
    const deny = () => within(panel("Run a command")).getByRole("button", { name: "Deny" });
    await user.click(deny());
    await user.click(screen.getByRole("button", { name: "Next request" }));
    expect(panel("Trust this folder?")).toBeTruthy();
    act(goBack);
    await screen.findByRole("region", { name: "Run a command" });
    expect(deny().getAttribute("aria-busy")).toBe("true");
    await user.click(deny());
    expect(spy).toHaveBeenCalledTimes(1);
    await release();
    expect(queryPanel()).toBeNull();
  });

  test("Deny sends a refusal, every button is busy and in the tab order while it is on its way, the clicked one shows a pending clock, and focus then moves to the composer", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    const { spy, release } = holdAnswers(source);
    await open();
    const region = panel("Run a command");
    await user.click(within(region).getByRole("button", { name: "Deny" }));
    expect(spy).toHaveBeenCalledWith("a", "r1", { kind: "approval", choice: "deny" });
    const choices = ["Approve once", "Approve for session", "Deny"].map((name) =>
      within(region).getByRole("button", { name }),
    );
    for (const button of choices) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(button.tabIndex).toBe(0);
    }
    expect(choices[2]!.querySelector("[data-pending]")).not.toBeNull();
    expect(choices[0]!.querySelector("[data-pending]")).toBeNull();
    expect(queryPanel()).not.toBeNull();
    await release();
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  });
});

describe("other sessions waiting", () => {
  test.each(["button", "command"])(
    "the %s visits every waiting session in time order and wraps without answering",
    async (path) => {
      const { user, source } = start([
        asking(questionRequest(), "a", T0 - 2 * minute),
        asking(trustRequest(), "b", T0 - minute),
        asking(approvalRequest(), "c", T0 - 3 * minute),
        session("d"),
      ]);
      const answer = vi.spyOn(source, "answer");
      await open("d");
      if (path === "command") act(toggleSidebar);
      const advance = async (title: string) => {
        if (path === "button") {
          await user.click(screen.getByRole("button", { name: "Next request" }));
        } else {
          await user.keyboard("{Control>}k{/Control}");
          const menu = within(await screen.findByRole("dialog", { name: "Command palette" }));
          await waitFor(() => expect(document.activeElement).toBe(menu.getByRole("combobox")));
          await user.paste("> next request");
          await user.keyboard("{Enter}");
        }
        await waitFor(() => expect(document.activeElement).toBe(panel(title)));
        expect(
          screen.getByRole("button", {
            name: "Next request",
            description: "2 other sessions waiting",
          }).title,
        ).toContain("next request in time order");
      };
      expect(screen.getByRole("button", { name: "Next request" }).title).toContain(
        "oldest request",
      );
      await advance("Run a command");
      await user.keyboard("{Enter}");
      expect(document.activeElement).toBe(panel("Run a command"));
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Approve once" }));
      await advance("The agent has questions");
      await advance("Trust this folder?");
      await advance("Run a command");
      expect(answer).not.toHaveBeenCalled();
    },
  );

  test("counts the other sessions and wraps from the newest request to the oldest", async () => {
    const { user, source } = start([
      asking(approvalRequest("r1"), "a", T0 - minute),
      asking(trustRequest("r2"), "b", T0 - 5 * minute),
      asking(secretRequest("r3"), "c", T0 - 10 * minute),
      session("d"),
    ]);
    await open("a");
    const region = panel("Run a command");
    expect(within(region).queryByRole("button", { name: "Next request" })).toBeNull();
    const others = screen.getByRole("button", {
      name: "Next request",
      description: "2 other sessions waiting",
    });
    expect(others.textContent).toContain("2");
    await user.click(others);
    expect(panel("Secret requested")).toBeTruthy();
    act(() => source.remove({ sessions: ["b"] }));
    expect(
      screen.getByRole("button", { name: "Next request", description: "1 other session waiting" }),
    ).toBeTruthy();
    act(() => source.remove({ sessions: ["a"] }));
    expect(screen.queryByRole("button", { name: "Next request" })).toBeNull();
  });

  test("opening another request keeps the question and message drafts with their session until the request closes", async () => {
    const { user, source } = start([
      asking(questionRequest(), "a"),
      asking(questionRequest(), "b"),
    ]);
    const answer = vi.spyOn(source, "answer");
    const written = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Your answer" });
    const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    const tests = () => screen.getByRole("checkbox", { name: /Tests/ });
    await open();
    await user.type(message(), "Follow up");
    await user.type(written(), "Ports first");
    await user.click(tests());
    await user.click(screen.getByRole("button", { name: "Next request" }));
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "b" });
    expect(written().value).toBe("");
    expect(message().value).toBe("");
    expect(document.activeElement).toBe(panel("The agent has questions"));
    act(goBack);
    await screen.findByRole("textbox", { name: "Your answer" });
    expect(written().value).toBe("Ports first");
    expect(tests().getAttribute("aria-checked")).toBe("true");
    expect(message().value).toBe("Follow up");
    expect(answer).not.toHaveBeenCalled();
    await open("b");
    act(() => source.put({ sessions: [session("a")] }));
    ask(source, asking(questionRequest(), "a"));
    await open("a");
    expect(written().value).toBe("");
    expect(tests().getAttribute("aria-checked")).toBe("false");
  });

  test("when the sidebar is hidden the title bar keeps one control and the command still works after answering", async () => {
    const { user, source } = start([asking(secretRequest(), "a"), asking(approvalRequest(), "b")]);
    const answer = vi.spyOn(source, "answer");
    await open();
    act(toggleSidebar);
    const field = () => screen.getByLabelText<HTMLInputElement>("API key for staging");
    const original = field();
    await user.type(original, "sample-value");
    const next = screen.getByRole("button", { name: "Next request" });
    expect(screen.getByRole("main").contains(next)).toBe(true);
    expect(panel("Secret requested").contains(next)).toBe(false);
    await user.click(next);
    expect(original.value).toBe("");
    expect(answer).not.toHaveBeenCalled();
    await user.click(within(panel("Run a command")).getByRole("button", { name: "Deny" }));
    expect(queryPanel()).toBeNull();
    expect(screen.getByRole("button", { name: "Next request" })).toBe(next);
    await user.keyboard("{Control>}k{/Control}");
    const menu = within(await screen.findByRole("dialog", { name: "Command palette" }));
    await waitFor(() => expect(document.activeElement).toBe(menu.getByRole("combobox")));
    await user.paste("> next secret");
    expect(menu.getByRole("option", { name: "Next request" })).toBeTruthy();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(panel("Secret requested")));
    expect(field().value).toBe("");
    expect(answer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Next request" })).toBeNull();
  });
});

describe("announcements", () => {
  const liveText = () =>
    [...document.querySelectorAll('[data-view="session"] > [aria-live="polite"]')]
      .map((region) => region.textContent)
      .join("");

  test("a request arriving for the open session is announced by its kind", async () => {
    const words: Array<[Request, string]> = [
      [approvalRequest("r1"), "Approval needed"],
      [questionRequest("r2"), "Question from the agent"],
      [secretRequest("r3"), "Secret requested"],
      [trustRequest("r4"), "Trust needed"],
    ];
    const { source } = start([session("a", { state: "working" })]);
    await open();
    expect(liveText()).toBe("");
    for (const [request, text] of words) {
      ask(source, asking(request));
      expect(liveText()).toContain(text);
    }
  });
});

describe("loading the request", () => {
  function holdDetails(source: ReturnType<typeof start>["source"]) {
    const real = source.requestDetails.bind(source);
    const held: Array<() => Promise<void>> = [];
    const spy = vi.spyOn(source, "requestDetails").mockImplementation(
      (session, request) =>
        new Promise<Outcome<Request>>((resolve) => {
          held.push(() => real(session, request).then(resolve));
        }),
    );
    return {
      spy,
      release: () =>
        act(async () => {
          await Promise.all(held.splice(0).map((go) => go()));
        }),
    };
  }

  const failedLoad = (message: string): Outcome<Request> => ({ ok: false, failure: { message } });

  test("shows a polite loading line until the details arrive, asking once", async () => {
    const { source } = start([asking(approvalRequest())]);
    const { spy, release } = holdDetails(source);
    await act(async () => {
      showView({ kind: "session", id: "a" });
    });
    const region = screen.getByRole("region", { name: "Approval needed" });
    const line = within(region).getByText("Loading the request…").closest("[role=status]")!;
    expect(line).toBeTruthy();
    expect(within(region).queryByRole("button", { name: "Approve once" })).toBeNull();
    await release();
    expect(panel("Run a command")).toBeTruthy();
    expect(loading()).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("a", "r1");
  });

  test("shows the failure and Try again, which loads the request; Stop still works", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    vi.spyOn(source, "requestDetails").mockResolvedValueOnce(failedLoad("The connection dropped."));
    const stop = vi.spyOn(source, "stop").mockResolvedValue({ ok: true, value: undefined });
    await open();
    const region = panel("Approval needed");
    const line = within(region).getByText("The connection dropped.").closest("[role=status]")!;
    expect(line).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledWith("a");
    await user.click(within(region).getByRole("button", { name: "Try again" }));
    await screen.findByRole("region", { name: "Run a command" });
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("a failed answer", () => {
  test("shows its message at the bottom of the panel, announced, with the buttons enabled again, except after request_closed until the source reports another request", async () => {
    const { user, source } = start([asking(approvalRequest("r1"))]);
    vi.spyOn(source, "answer")
      .mockResolvedValueOnce({
        ok: false,
        failure: { message: "The server refused.", code: errorCode.invalidParams },
      })
      .mockResolvedValue({
        ok: false,
        failure: { message: requestClosedText, code: errorCode.requestClosed },
      });
    await open();
    const region = panel("Run a command");
    await user.click(within(region).getByRole("button", { name: "Deny" }));
    const alert = await within(region).findByRole("alert");
    expect(alert.textContent).toBe("The server refused.");
    expect(region.lastElementChild).toBe(alert);
    for (const name of ["Approve once", "Deny"]) {
      expect(within(region).getByRole("button", { name }).getAttribute("aria-disabled")).not.toBe(
        "true",
      );
    }
    await user.click(within(region).getByRole("button", { name: "Deny" }));
    await waitFor(() =>
      expect(within(region).getByRole("alert").textContent).toBe(requestClosedText),
    );
    for (const button of within(region).getAllByRole("button")) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.getAttribute("aria-busy")).toBeNull();
    }
    act(() => source.put({ sessions: [asking(approvalRequest("r1"), "a", T0)] }));
    expect(
      within(panel("Run a command"))
        .getByRole("button", { name: "Deny" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    ask(source, asking(approvalRequest("r2", { title: "Run another command" })));
    const next = await screen.findByRole("region", { name: "Run another command" });
    expect(
      within(next).getByRole("button", { name: "Deny" }).getAttribute("aria-disabled"),
    ).not.toBe("true");
    expect(screen.queryByText(requestClosedText)).toBeNull();
  });
});

describe("several requests", () => {
  test("show the oldest, then the next once the source reports it", async () => {
    const first = approvalRequest("r1");
    const second = approvalRequest("r2", { title: "Run the second command" });
    const entry = asking(first);
    const { source } = start([entry]);
    source.write("a", openItem(second));
    await open();
    expect(panel("Run a command")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Run the second command" })).toBeNull();
    source.write("a", {
      ...openItem(first),
      outcome: "answered",
      choice: { label: "Deny", allows: false },
    } as never);
    const next = needing("a", "approval", T0, {}, second, 2);
    act(() => source.put({ sessions: [next] }));
    const region = await screen.findByRole("region", { name: "Run the second command" });
    expect(
      within(region).getByRole("button", { name: "Deny" }).getAttribute("aria-disabled"),
    ).not.toBe("true");
  });
});

test.each([approvalRequest()])(
  "the $kind prompt covers native contents until dismissed",
  async (request) => {
    const { source } = start([session("a", { state: "working" })]);
    await open();
    const body = document.createElement("div");
    body.getBoundingClientRect = () => new DOMRect(0, 0, 350, 450);
    const place = vi.fn();
    const off = placeNative(body, place);
    try {
      expect(place).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 350, height: 450 });
      ask(source, asking(request));
      await waitFor(() => expect(place).toHaveBeenLastCalledWith(null));
      act(() => source.put({ sessions: [session("a", { state: "working" })] }));
      await waitFor(() =>
        expect(place).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 350, height: 450 }),
      );
    } finally {
      off();
    }
  },
);
