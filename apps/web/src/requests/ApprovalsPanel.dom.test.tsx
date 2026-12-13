import { placeNative } from "../shell/place-native";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import type { FileChange } from "../diff/model";
import { showView } from "../history/history";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { errorCode } from "@whaleshark/protocol";
import { deferred } from "../test/agents";
import { connectedState } from "../test/server";
import { renderApp } from "../test/app";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import { minute, needing, openItem, project, session, T0 } from "../test/sessions";
import type { Outcome } from "../sessions/project-actions";
import { hiddenRanges } from "../ui/Revealed";
import { approvalChoices, requestClosedText, type Request } from "./model";

/** An agent that answers nothing, so a test decides what the session does next. */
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

/** Makes the source's answer wait until the test lets it go. */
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
    ask(source, asking(approvalRequest()));
    const region = await screen.findByRole("region", { name: "Run a command" });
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

  test("shows a tool with no input by its name only", async () => {
    start([
      asking(
        approvalRequest("r1", {
          title: "Use a tool",
          subject: { kind: "tool", name: "browser_back", input: null },
        }),
      ),
    ]);
    await open();
    const region = panel("Use a tool");
    expect(within(region).getByText("browser_back")).toBeTruthy();
    expect(region.querySelector("pre")).toBeNull();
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

describe("hidden characters", () => {
  const samples = hiddenRanges.flatMap(([low, high]) => (low === high ? [low] : [low, high]));
  const marked = () =>
    [...queryPanel()!.querySelectorAll<HTMLElement>("[data-hidden-character]")].map(
      (mark) => mark.dataset.hiddenCharacter,
    );
  const name = (code: number) => `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;

  test.each(samples)(
    "U+%i is marked in each field of an approval and a trust request",
    async (code) => {
      const hidden = String.fromCodePoint(code);
      const edit: FileChange = {
        change: "modified",
        path: `a${hidden}b.ts`,
        binary: false,
        hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: `x${hidden}y` }] }],
      };
      const subjects = [
        [{ kind: "command", command: `cat a${hidden}b` } as const, 1],
        [{ kind: "tool", name: `look${hidden}up`, input: `{"q": "a${hidden}b"}` } as const, 2],
        [{ kind: "edit", changes: [edit] } as const, 2],
      ] as const;
      for (const [subject, count] of subjects) {
        const { unmount } = start([asking(approvalRequest("r1", { subject }))]);
        await open();
        expect(marked()).toEqual(Array.from({ length: count }, () => name(code)));
        unmount();
      }
      start([asking({ ...trustRequest(), folder: `/code/a${hidden}b` })]);
      await open();
      expect(marked()).toEqual([name(code)]);
    },
  );

  test("copying a field gives the original characters", async () => {
    const command = `cat a${String.fromCharCode(0x202e)}b${String.fromCharCode(0x200b)}`;
    const first = start([asking(approvalRequest("r1", { subject: { kind: "command", command } }))]);
    await open();
    expect(queryPanel()!.querySelector("pre")!.textContent).toBe(command);
    first.unmount();
    start([asking({ ...trustRequest(), folder: command })]);
    await open();
    expect(queryPanel()!.querySelector("p.font-code")!.textContent).toBe(command);
  });

  test("a question's text and options, and an approval's reason, are drawn as they are", async () => {
    const hidden = String.fromCharCode(0x202e);
    const reason = `Because${hidden}`;
    start([
      asking(approvalRequest("r1", { reason })),
      asking(
        {
          id: "q",
          kind: "question",
          questions: [
            {
              text: `Which${hidden}?`,
              header: `Head${hidden}`,
              multiple: false,
              written: false,
              options: [{ label: `One${hidden}`, description: `Why${hidden}` }],
            },
          ],
        },
        "b",
      ),
    ]);
    await open();
    expect(marked()).toEqual([]);
    expect(screen.getByText(reason)).toBeTruthy();
    await open("b");
    expect(marked()).toEqual([]);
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
  const field = () => screen.getByLabelText<HTMLInputElement>("API key for staging");
  const button = (name: string) => within(panel("Secret requested")).getByRole("button", { name });
  const editValue = (value: string) => fireEvent.change(field(), { target: { value } });
  const disabled = () => button("Provide").getAttribute("aria-disabled") === "true";
  const feedback = () => document.getElementById(field().getAttribute("aria-describedby")!)!;
  const cleared = (input: HTMLInputElement) => {
    expect(input.value === "").toBe(true);
    expect(input.type).toBe("password");
  };

  test("plain label and reason mark hidden characters", async () => {
    const what = "**key**\u202e";
    start([asking({ ...secretRequest(), what, why: "Why\u200b" })]);
    await open();
    const region = panel("Secret requested");
    expect(within(region).getByLabelText(what)).toBeTruthy();
    expect(region.querySelectorAll("[data-hidden-character]")).toHaveLength(2);
    expect(region.querySelector("strong")).toBeNull();
  });

  test("Provide checks code points, UTF-8 bytes and NUL before Enter", async () => {
    const { source } = start([asking(secretRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const input = field();
    expect(input.getAttribute("autocorrect")).toBe("off");
    expect(feedback().getAttribute("role")).toBe("status");
    editValue("🐳".repeat(3));
    expect(disabled()).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    editValue("🐳".repeat(4));
    expect(disabled()).toBe(false);
    const full = "🐳".repeat(2048);
    editValue(full);
    expect(disabled()).toBe(false);
    editValue(full + "x");
    expect(input.value.length).toBe(full.length + 1);
    expect(disabled()).toBe(true);
    expect(feedback().textContent).toBe("The secret is too long");
    fireEvent.keyDown(input, { key: "Enter" });
    editValue("");
    fireEvent.paste(input, { clipboardData: { getData: () => "test\0value" } });
    expect(feedback().textContent).toBe("The secret cannot hold a NUL character");
    expect(disabled()).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(answer.mock.calls.length).toBe(0);
  });

  test.each(["paste", "drop"] as const)(
    "%s checks internal and trailing line breaks before insertion",
    async (action) => {
      start([asking(secretRequest())]);
      await open();
      const input = field();
      const insert = (value: string) => {
        const data = { getData: () => value };
        const accepted =
          action === "paste"
            ? fireEvent.paste(input, { clipboardData: data })
            : fireEvent.drop(input, { dataTransfer: data });
        expect(accepted).toBe(false);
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
    },
  );

  test.each(["Provide", "Decline"])(
    "%s clears and masks before sending and waits for the directory",
    async (action) => {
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
          expect(
            given.kind === "secret" && given.value === (action === "Provide" ? invented : null),
          ).toBe(true);
          return { ok: true, value: undefined };
        });
      fireEvent.keyDown(input, { key: "Enter", isComposing: true });
      fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
      expect(answer.mock.calls.length).toBe(0);
      if (action === "Provide") fireEvent.keyDown(input, { key: "Enter" });
      else fireEvent.click(button("Decline"));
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
      ask(source, asking(secretRequest("r2")));
      await waitFor(() => expect(field().disabled).toBe(false));
      cleared(field());
    },
  );

  test("two clicks before the panel redraws send only one answer", async () => {
    const { source } = start([asking(secretRequest())]);
    const { spy, release } = holdAnswers(source);
    await open();
    const decline = button("Decline");
    act(() => {
      decline.click();
      decline.click();
    });
    expect(spy.mock.calls.length).toBe(1);
    await release();
  });

  test("returning during a lost reply keeps the request busy until fresh input is needed", async () => {
    const { source, user } = start([asking(secretRequest()), session("b")]);
    const pending = deferred<Outcome<void>>();
    const answer = vi.spyOn(source, "answer").mockReturnValue(pending.promise);
    await open();
    editValue("lost-218");
    await user.click(button("Provide"));
    await open("b");
    await open();
    cleared(field());
    expect(field().disabled).toBe(true);
    await user.click(button("Decline"));
    await act(async () => pending.resolve({ ok: false, failure: { message: "Connection lost" } }));
    expect(await screen.findByText("Connection lost")).toBeTruthy();
    expect(field().disabled).toBe(false);
    expect(disabled()).toBe(true);
    expect(answer.mock.calls.length).toBe(1);
  });

  test.each([true, false])("a failed answer needs fresh input, closed = %s", async (closed) => {
    const { source, user } = start([asking(secretRequest())]);
    await open();
    const message = closed ? requestClosedText : "The server refused.";
    const answer = vi.spyOn(source, "answer").mockResolvedValue({
      ok: false,
      failure: closed ? { message, code: errorCode.requestClosed } : { message },
    });
    editValue("temporary-218");
    await user.click(button("Show"));
    await user.dblClick(button("Provide"));
    expect(await screen.findByText(message)).toBeTruthy();
    cleared(field());
    expect(disabled()).toBe(true);
    expect(field().disabled).toBe(closed);
    expect(button("Decline").getAttribute("aria-disabled") === "true").toBe(closed);
    expect(answer.mock.calls.length).toBe(1);
    if (!closed) {
      editValue("replacement-218");
      expect(disabled()).toBe(false);
    }
  });

  test("switching away, another client's answer, a machine change and unmount wipe even the removed field", async () => {
    const { source, user, unmount } = start([asking(secretRequest()), session("b")]);
    await open();
    const fill = async () => {
      const input = field();
      editValue("discard-218");
      await user.click(button("Show"));
      expect(input.type).toBe("text");
      return input;
    };
    const first = await fill();
    await open("b");
    cleared(first);
    await open();
    cleared(field());
    const second = await fill();
    ask(source, asking(secretRequest("r2")));
    await waitFor(() => expect(field()).not.toBe(second));
    cleared(second);
    const third = await fill();
    vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      state: connectedState(2, "1", [], "remote"),
      machine: "Remote",
      live: true,
      tooOld: false,
    });
    act(() => source.put({ sessions: [asking(secretRequest("r2"), "a", T0)] }));
    await waitFor(() => expect(field()).not.toBe(third));
    cleared(third);
    const last = await fill();
    unmount();
    cleared(last);
  });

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
    vi.spyOn(source, "answer").mockResolvedValue({ ok: true, value: undefined });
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
    ask(source, asking(approvalRequest("r2", { title: "Run another command" })));
    const region = await screen.findByRole("region", { name: "Run another command" });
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
    ask(source, asking(approvalRequest()));
    await screen.findByRole("region", { name: "Run a command" });
    expect(document.activeElement).toBe(conversation);
  });

  test("a session that is archived or snoozed and needs you still answers from its panel", async () => {
    const request = approvalRequest();
    const entry = needing(
      "a",
      "approval",
      T0,
      { archivedAt: T0, snoozedUntil: T0 + 60 * minute },
      request,
    );
    requests.set(entry, request);
    const { user, source } = start([entry]);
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
      ask(source, asking(request));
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

  test("Try again that fails again shows the failure again, with focus kept in the panel", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    vi.spyOn(source, "requestDetails")
      .mockResolvedValueOnce(failedLoad("First."))
      .mockResolvedValueOnce(failedLoad("Second."));
    await open();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Second.");
    expect(panel("Approval needed").contains(document.activeElement)).toBe(true);
  });

  test("a request the source cannot find shows its failure", async () => {
    const { source } = start([asking(approvalRequest())]);
    source.write("a", { ...openItem(approvalRequest()), outcome: "cancelled" } as never);
    await open();
    expect(screen.getByText(requestClosedText)).toBeTruthy();
  });
});

describe("an approval's reason", () => {
  test("shows below the title in the small role, and not when it is null", async () => {
    start([asking(approvalRequest("r1", { reason: "To run the tests." }))]);
    await open();
    const region = panel("Run a command");
    const reason = within(region).getByText("To run the tests.");
    expect(reason.className).toContain("text-small");
    const title = within(region).getByRole("heading", { name: "Run a command" });
    expect(title.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("is absent without a reason", async () => {
    start([asking(approvalRequest())]);
    await open();
    expect(panel("Run a command").querySelectorAll("p.text-muted")).toHaveLength(0);
  });
});

describe("a failed answer", () => {
  test("shows its message at the bottom of the panel, announced, with the buttons enabled again", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    vi.spyOn(source, "answer").mockResolvedValue({
      ok: false,
      failure: { message: "The server refused.", code: errorCode.invalidParams },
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
  });

  test("the line goes when the next answer is sent", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    const answer = vi.spyOn(source, "answer").mockResolvedValueOnce({
      ok: false,
      failure: { message: "The server refused." },
    });
    await open();
    await user.click(screen.getByRole("button", { name: "Deny" }));
    await screen.findByText("The server refused.");
    answer.mockResolvedValue({ ok: true, value: undefined });
    await user.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(screen.queryByText("The server refused.")).toBeNull());
  });

  test("after request_closed the buttons stay disabled until the source reports another request", async () => {
    const { user, source } = start([asking(approvalRequest("r1"))]);
    vi.spyOn(source, "answer").mockResolvedValue({
      ok: false,
      failure: { message: requestClosedText, code: errorCode.requestClosed },
    });
    await open();
    const region = panel("Run a command");
    await user.click(within(region).getByRole("button", { name: "Deny" }));
    expect((await within(region).findByRole("alert")).textContent).toBe(requestClosedText);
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

describe("accessibility", () => {
  test("the loading and failure lines are polite status regions", async () => {
    const { source } = start([asking(approvalRequest())]);
    vi.spyOn(source, "requestDetails").mockResolvedValue({
      ok: false,
      failure: { message: "Down." },
    });
    await open();
    expect(screen.getByText("Down.").closest("[role=status]")).not.toBeNull();
  });
});

test.each([approvalRequest(), secretRequest()])(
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
