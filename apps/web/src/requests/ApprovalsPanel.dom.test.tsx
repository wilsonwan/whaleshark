import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import type { FileChange } from "../diff/model";
import { showView } from "../history/history";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { renderApp } from "../test/app";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import { minute, needing, project, session, T0 } from "../test/sessions";
import { approvalChoices, type Request } from "./model";

/** An agent that answers nothing, so a test decides what the session does next. */
const quietAgent: MockOptions = { agent: { reply: () => [], followUp: () => [] } };

function start(sessions: Session[]) {
  const source = createMockSource({ projects: [project("p1")], sessions }, quietAgent);
  return { ...renderApp({ source }), source };
}

/** A session that needs the user with the given request. */
const asking = (request: Request, id = "a", at = T0 - minute) =>
  needing(id, request.kind, at, {}, request);

async function open(id = "a") {
  await act(async () => {
    showView({ kind: "session", id });
    await Promise.resolve();
  });
}

const panel = (name: string) => screen.getByRole("region", { name });
const queryPanel = () =>
  document.querySelector<HTMLElement>("section[aria-labelledby]:has(h2)") ?? null;
const buttonNames = (element: HTMLElement) =>
  within(element)
    .getAllByRole("button")
    .map((button) => button.textContent);

/** Makes the source's answer wait until the test lets it go. */
function holdAnswers(source: ReturnType<typeof start>["source"]) {
  const real = source.answer.bind(source);
  const held: Array<() => Promise<void>> = [];
  const spy = vi.spyOn(source, "answer").mockImplementation(
    (session, request, answer) =>
      new Promise<void>((resolve) => {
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
    act(() => source.put({ sessions: [asking(approvalRequest())] }));
    const region = panel("Run a command");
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

  test("is a region named by its title, with a heading and a badge of its kind", async () => {
    start([asking(questionRequest())]);
    await open();
    const region = panel("The agent has questions");
    expect(within(region).getByRole("heading", { name: "The agent has questions" })).toBeTruthy();
    expect(within(region).getByText("Question")).toBeTruthy();
  });
});

describe("an approval", () => {
  test("shows its command in full, and a button per choice in order, the first that allows primary", async () => {
    const command = `${"x".repeat(10_000)}\nsecond line`;
    const choices = approvalChoices([
      { id: "no", label: "Deny", allows: false },
      { id: "yes", label: "Approve once", allows: true },
      { id: "always", label: "Approve for session", allows: true },
    ]);
    start([asking(approvalRequest("r1", { subject: { kind: "command", command }, choices }))]);
    await open();
    const region = panel("Run a command");
    expect(region.querySelector("pre")?.textContent).toBe(command);
    expect(buttonNames(region)).toEqual(["Deny", "Approve once", "Approve for session"]);
    const approve = within(region).getByRole("button", { name: "Approve once" });
    expect(approve.className).toContain("bg-btn-primary");
    expect(within(region).getByRole("button", { name: "Deny" }).className).not.toContain(
      "bg-btn-primary",
    );
  });

  test("shows file changes as diffs, every line up to the limit", async () => {
    const lines = Array.from({ length: 2500 }, (_, index) => ({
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
    expect(second.querySelectorAll("[data-line]")).toHaveLength(2000);
    expect(within(region).getByText("500 lines not shown")).toBeTruthy();
    expect(within(region).queryByText(/Show .* more/)).toBeNull();
    expect(buttonNames(region).slice(-3)).toEqual(["Approve once", "Approve for session", "Deny"]);
  });

  test("shows another tool's name and its input", async () => {
    start([
      asking(
        approvalRequest("r1", {
          title: "Use a tool",
          subject: { kind: "tool", name: "browser_navigate", input: '{ "url": "https://x" }' },
        }),
      ),
    ]);
    await open();
    const region = panel("Use a tool");
    expect(within(region).getByText("browser_navigate")).toBeTruthy();
    expect(region.querySelector("pre")?.textContent).toBe('{ "url": "https://x" }');
  });

  test("each choice sends its own answer", async () => {
    for (const [label, choice] of [
      ["Approve once", "once"],
      ["Approve for session", "session"],
      ["Deny", "deny"],
    ] as const) {
      const { user, source, unmount } = start([asking(approvalRequest())]);
      const answer = vi.spyOn(source, "answer");
      await open();
      await user.click(within(panel("Run a command")).getByRole("button", { name: label }));
      expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "approval", choice });
      unmount();
    }
  });
});

describe("hidden characters in an approval", () => {
  const override = String.fromCharCode(0x202e);
  const subjects = [
    { kind: "command", command: `cat a${override}b` },
    { kind: "tool", name: `look${override}up`, input: `{"q": "a${override}b"}` },
    { kind: "edit", changes: [{ change: "added", path: `a${override}b.ts`, binary: true }] },
  ] as const;

  test.each(subjects)("show as marks in a subject of kind $kind", async (subject) => {
    start([asking(approvalRequest("r1", { subject }))]);
    await open();
    const marks = [...queryPanel()!.querySelectorAll<HTMLElement>("[data-hidden-character]")];
    expect(marks.map((mark) => mark.dataset.hiddenCharacter)).toEqual(
      subject.kind === "tool" ? ["U+202E", "U+202E"] : ["U+202E"],
    );
  });
});

describe("a question", () => {
  test("shows each question with its header, text and options, named by its text", async () => {
    start([asking(questionRequest())]);
    await open();
    const region = panel("The agent has questions");
    expect(within(region).getByText("Scope")).toBeTruthy();
    const radios = within(region).getByRole("radiogroup", { name: "Which part first?" });
    expect(within(radios).getAllByRole("radio")).toHaveLength(2);
    expect(within(region).getByText("The reconnect loop.").className).toContain("text-muted");
    const checks = within(region).getByRole("group", { name: "Which checks?" });
    expect(within(checks).getAllByRole("checkbox")).toHaveLength(2);
    expect(within(region).getAllByRole("textbox", { name: "Your answer" })).toHaveLength(1);
    expect(buttonNames(region)).toEqual(["Send answer", "Dismiss"]);
  });

  test("a written answer clears a single choice, and a choice clears the written answer", async () => {
    const { user } = start([asking(questionRequest())]);
    await open();
    const region = panel("The agent has questions");
    const loop = within(region).getByRole("radio", { name: /Loop/ });
    const written = within(region).getByRole<HTMLInputElement>("textbox", { name: "Your answer" });
    await user.click(loop);
    expect(loop.getAttribute("aria-checked")).toBe("true");
    await user.type(written, "Mine");
    expect(loop.getAttribute("aria-checked")).toBe("false");
    await user.click(loop);
    expect(written.value).toBe("");
    expect(loop.getAttribute("aria-checked")).toBe("true");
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
    await user.type(within(region).getByRole("textbox", { name: "Your answer" }), "Ports first");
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

  test("Enter in the written answer sends once every question is answered", async () => {
    const { user, source } = start([asking(questionRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = panel("The agent has questions");
    const written = within(region).getByRole("textbox", { name: "Your answer" });
    await user.type(written, "Mine{Enter}");
    expect(answer).not.toHaveBeenCalled();
    await user.click(within(region).getByRole("checkbox", { name: /Lint/ }));
    await user.type(written, "{Enter}");
    expect(answer).toHaveBeenCalledTimes(1);
  });

  test("Dismiss sends a dismissal", async () => {
    const { user, source } = start([asking(questionRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "question", answers: null });
  });

  test("ten options with long descriptions scroll in the body, with the buttons outside it", async () => {
    const option = (index: number) => ({
      label: `Option ${index}`,
      description: "A long description. ".repeat(30),
    });
    const options = [
      option(0),
      ...Array.from({ length: 9 }, (_, index) => option(index + 1)),
    ] as const;
    start([
      asking({
        id: "q",
        kind: "question",
        questions: [{ text: "Pick", header: null, multiple: false, written: false, options }],
      }),
    ]);
    await open();
    const region = panel("The agent has a question");
    const body = region.querySelector<HTMLElement>("[data-panel-body]")!;
    expect(body.className).toContain("overflow-y-auto");
    expect(within(body).getAllByRole("radio")).toHaveLength(10);
    expect(within(body).queryByRole("button", { name: "Send answer" })).toBeNull();
  });
});

describe("a secret", () => {
  test("shows what is asked and why, in a password field that shows and hides", async () => {
    const { user } = start([asking(secretRequest())]);
    await open();
    const region = panel("Secret requested");
    expect(within(region).getByText("To read health checks.")).toBeTruthy();
    const input = within(region).getByLabelText<HTMLInputElement>("API key for staging");
    expect(input.type).toBe("password");
    expect(input.getAttribute("spellcheck")).toBe("false");
    expect(input.getAttribute("autocomplete")).toBe("off");
    await user.click(within(region).getByRole("button", { name: "Show" }));
    expect(input.type).toBe("text");
    await user.click(within(region).getByRole("button", { name: "Hide" }));
    expect(input.type).toBe("password");
  });

  test("Provide is enabled with a value; Enter provides; the value is then in no element", async () => {
    const { user, source } = start([asking(secretRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = panel("Secret requested");
    const provide = within(region).getByRole("button", { name: "Provide" });
    expect(provide.getAttribute("aria-disabled")).toBe("true");
    const input = within(region).getByLabelText<HTMLInputElement>("API key for staging");
    await user.type(input, "hunter2-key");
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

  test("the field is emptied as soon as the value is sent", async () => {
    const { user, source } = start([asking(secretRequest())]);
    holdAnswers(source);
    await open();
    const input = screen.getByLabelText<HTMLInputElement>("API key for staging");
    await user.type(input, "s3cret");
    await user.click(screen.getByRole("button", { name: "Provide" }));
    expect(input.value).toBe("");
    expect(queryPanel()).not.toBeNull();
  });

  test("Decline sends a refusal", async () => {
    const { user, source } = start([asking(secretRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    await user.click(screen.getByRole("button", { name: "Decline" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "secret", value: null });
  });
});

describe("trust", () => {
  test("shows the folder in the code font and why, with Trust and Don't trust", async () => {
    const { user, source } = start([asking(trustRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = panel("Trust this folder?");
    expect(within(region).getByText("/code/p1").className).toContain("font-code");
    expect(within(region).getByText("Its scripts run only in a trusted folder.")).toBeTruthy();
    expect(buttonNames(region)).toEqual(["Trust", "Don't trust"]);
    expect(within(region).getByRole("button", { name: "Trust" }).className).toContain(
      "bg-btn-primary",
    );
    await user.click(within(region).getByRole("button", { name: "Don't trust" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "trust", trusted: false });
  });

  test("Trust sends trust", async () => {
    const { user, source } = start([asking(trustRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    await user.click(screen.getByRole("button", { name: "Trust" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "trust", trusted: true });
  });
});

describe("answering", () => {
  test("while the answer is on its way every button is busy and in the tab order, the clicked one spins", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    const { release } = holdAnswers(source);
    await open();
    const region = panel("Run a command");
    await user.click(within(region).getByRole("button", { name: "Approve once" }));
    const choices = ["Approve once", "Approve for session", "Deny"].map((name) =>
      within(region).getByRole("button", { name }),
    );
    for (const button of choices) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(button.tabIndex).toBe(0);
    }
    expect(choices[0]!.querySelector("[data-spinner]")).not.toBeNull();
    expect(choices[1]!.querySelector("[data-spinner]")).toBeNull();
    // The panel stays until the source reports the request gone.
    expect(queryPanel()).not.toBeNull();
    await release();
    expect(queryPanel()).toBeNull();
  });

  test("while the answer is on its way, Show and the other-sessions button are disabled too", async () => {
    const { user, source } = start([
      asking(secretRequest("r1"), "a", T0 - minute),
      asking(trustRequest("r2"), "b", T0 - 5 * minute),
    ]);
    const { release } = holdAnswers(source);
    await open("a");
    const region = panel("Secret requested");
    const input = within(region).getByLabelText<HTMLInputElement>("API key for staging");
    await user.click(within(region).getByRole("button", { name: "Decline" }));
    const buttons = within(region).getAllByRole("button");
    expect(
      buttons.map((button) => button.textContent || button.getAttribute("aria-label")),
    ).toEqual(["1 other session waiting", "Show", "Provide", "Decline"]);
    for (const button of buttons) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.tabIndex).toBe(0);
    }
    await user.click(within(region).getByRole("button", { name: "Show" }));
    expect(input.type).toBe("password");
    await user.click(within(region).getByRole("button", { name: "1 other session waiting" }));
    expect(panel("Secret requested")).toBe(region);
    await release();
  });

  test("the panel stays while the source still reports the request, and its buttons come back", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    vi.spyOn(source, "answer").mockResolvedValue(undefined);
    await open();
    await user.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Deny" }).getAttribute("aria-disabled")).not.toBe(
        "true",
      ),
    );
    expect(panel("Run a command")).toBeTruthy();
  });

  test("when the request changes while an answer is sent, the new one shows with its buttons enabled", async () => {
    const { user, source } = start([asking(approvalRequest("r1"))]);
    holdAnswers(source);
    await open();
    await user.click(screen.getByRole("button", { name: "Approve once" }));
    act(() =>
      source.put({ sessions: [asking(approvalRequest("r2", { title: "Run another command" }))] }),
    );
    const region = panel("Run another command");
    expect(
      within(region).getByRole("button", { name: "Deny" }).getAttribute("aria-disabled"),
    ).not.toBe("true");
  });

  test("switching session while an answer is sent: it still goes through, and the other opens", async () => {
    const { user, source } = start([
      asking(approvalRequest("r1"), "a"),
      session("b", { title: "Other" }),
    ]);
    const { spy, release } = holdAnswers(source);
    await open("a");
    await user.click(screen.getByRole("button", { name: "Approve once" }));
    await user.click(screen.getByRole("button", { name: /^Other,/ }));
    expect(queryPanel()).toBeNull();
    await release();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(source.getState()!.sessions.find((entry) => entry.id === "a")?.state).toBe("working");
  });

  test("when the panel goes with focus inside it, focus moves to the composer", async () => {
    const { user } = start([asking(approvalRequest())]);
    await open();
    await user.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(queryPanel()).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  });

  test("when the panel goes with focus elsewhere, focus stays", async () => {
    const { source } = start([asking(approvalRequest())]);
    await open();
    const conversation = screen.getByRole("region", { name: "Conversation" });
    conversation.focus();
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(document.activeElement).toBe(conversation);
  });

  test("a request that arrives never takes focus", async () => {
    const { source } = start([session("a", { state: "working" })]);
    await open();
    const conversation = screen.getByRole("region", { name: "Conversation" });
    conversation.focus();
    act(() => source.put({ sessions: [asking(approvalRequest())] }));
    expect(document.activeElement).toBe(conversation);
  });

  test("a session that is archived or snoozed and needs you still answers from its panel", async () => {
    const request = approvalRequest();
    const { user, source } = start([
      needing("a", "approval", T0, { archivedAt: T0, snoozedUntil: T0 + 60 * minute }, request),
    ]);
    const answer = vi.spyOn(source, "answer");
    await open();
    await user.click(screen.getByRole("button", { name: "Approve once" }));
    expect(answer).toHaveBeenCalledTimes(1);
  });
});

describe("other sessions waiting", () => {
  test("counts the other sessions that need you and opens the one whose request is oldest", async () => {
    const { user, source } = start([
      asking(approvalRequest("r1"), "a", T0 - minute),
      asking(trustRequest("r2"), "b", T0 - 5 * minute),
      asking(secretRequest("r3"), "c", T0 - 10 * minute),
      session("d"),
    ]);
    await open("a");
    const region = panel("Run a command");
    const others = within(region).getByRole("button", { name: "2 other sessions waiting" });
    await user.click(others);
    expect(panel("Secret requested")).toBeTruthy();
    act(() => source.remove({ sessions: ["b"] }));
    expect(screen.getByRole("button", { name: "1 other session waiting" })).toBeTruthy();
    act(() => source.remove({ sessions: ["a"] }));
    expect(screen.queryByRole("button", { name: /other sessions? waiting/ })).toBeNull();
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
      act(() => source.put({ sessions: [asking(request)] }));
      expect(liveText()).toContain(text);
    }
  });

  test("opening a session that already has a request says nothing", async () => {
    start([asking(approvalRequest()), asking(trustRequest("t"), "b")]);
    await open("a");
    await open("b");
    expect(liveText()).toBe("");
  });

  test("nothing answers a request but the user", async () => {
    const { source } = start([asking(approvalRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    fireEvent.keyDown(document.body, { key: "Enter" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(answer).not.toHaveBeenCalled();
    expect(panel("Run a command")).toBeTruthy();
  });
});
