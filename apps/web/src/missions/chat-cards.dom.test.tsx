import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { errorCode } from "@whaleshark/protocol";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import type { Desktop, DesktopNotifications } from "../desktop";
import { resetReviews } from "../proofs";
import { type Request, requestCard, settleTime } from "../requests";
import { writeSavedSetting } from "../saved-settings";
import { failed, ok, type Session } from "../sessions";
import { createAgentSource, deferred, done, failure } from "../test/agents";
import { createMockSource, currentView, getHistory, renderApp, showView } from "../test/app";
import { chatCard, findChatCard, inChatCard, letCardsSettle, queryChatCard } from "../test/cards";
import { useFastClock } from "../test/fast-clock";
import { colourQuestion, friendsAsked, missionId } from "../test/missions";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import { needing, openItem, session } from "../test/sessions";
import { keptCardsKey } from "./kept-cards";

const idOf = (name: string) => name.padEnd(22, "_");
const place = { kind: "mission", machine: "local", id: missionId } as const;
const colours = "Question from the thread Choose the colours";
const windows = "Permission for the thread Windows installer";
const coordinator = "The coordinator asks";
const chatBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const stateOf = (name: string) => queryChatCard(name)?.dataset.cardState;
const pressed = (name: string, button: string | RegExp) =>
  inChatCard(name).getByRole("button", { name: button });

type Within = ReturnType<typeof inChatCard>;
type Asked = ReturnType<typeof friendsAsked>;

function sourceOf(request?: Request, change: (asked: Asked) => void = () => {}) {
  const asked = friendsAsked(request);
  change(asked);
  const { getConnection, subscribeConnection, disconnect, reconnect } = createAgentSource({
    sessions: [],
  });
  const source = createMockSource(asked.sample, { missions: [asked.mission] });
  return { ...source, getConnection, subscribeConnection, disconnect, reconnect };
}
type Source = ReturnType<typeof sourceOf>;

async function open(
  source: Source = sourceOf(),
  { settled = true, ...options }: { settled?: boolean; desktop?: Desktop } = {},
) {
  const app = renderApp({ source, ...options });
  act(() => showView(place));
  await screen.findByText(/^Joining works now/);
  if (settled) letCardsSettle();
  return { ...app, source, answer: vi.spyOn(source, "answer") };
}

const fieldsOf = (source: Source, id: string) => {
  const {
    state: _state,
    request: _request,
    ...fields
  } = source.getState()!.sessions.find((one) => one.id === id)!;
  return fields;
};

/** Lets a session ask for something more, or for the first time. */
function ask(source: Source, id: string, request: Request, at = Date.now()) {
  act(() => {
    const { seq } = source.write(id, openItem(request, at));
    const { state: _state, request: _request, ...fields } = needing(id, request.kind, at);
    const asked = { id: request.id, kind: request.kind, at, seq };
    source.put({
      sessions: [
        { ...fields, ...fieldsOf(source, id), state: "needs-you", request: asked } as Session,
      ],
    });
  });
}

async function fromThread(request: Request, press: (card: Within) => void) {
  const { answer } = await open(sourceOf(request));
  act(() => showView({ ...place, thread: idOf("colours") }));
  await waitFor(() => expect(requestCard("colours")).toBeTruthy());
  const card = within(requestCard("colours")!);
  await waitFor(() => expect(card.queryByText("Loading the request…")).toBeNull());
  letCardsSettle();
  press(card);
  await waitFor(() => expect(answer).toHaveBeenCalled());
  const calls = answer.mock.calls;
  cleanup();
  localStorage.clear();
  return calls;
}

const click = (card: Within, name: string | RegExp, role = "button") =>
  fireEvent.click(card.getByRole(role, { name }));

describe("an answer in the chat sends what the thread sends, once", () => {
  const written = (card: Within, send: string) => {
    fireEvent.change(card.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "Purple" },
    });
    click(card, send);
  };
  const several = {
    id: "extras",
    kind: "question",
    questions: [{ ...colourQuestion.questions[0]!, multiple: true }],
  } satisfies Request;
  type Press = (card: Within) => void;
  const cases: [string, Request, string, Press, Press][] = [
    [
      "a choice",
      colourQuestion,
      "Question from",
      (card) => click(card, "Green"),
      (card) => click(card, "Green"),
    ],
    [
      "written words",
      colourQuestion,
      "Question from",
      (card) => {
        click(card, "Write another answer");
        written(card, "Send");
      },
      (card) => {
        click(card, "Write another answer");
        written(card, "Send");
      },
    ],
    [
      "several answers",
      several,
      "Question from",
      (card) => {
        click(card, /Green/, "checkbox");
        click(card, /Orange/, "checkbox");
        click(card, "Send answer");
      },
      (card) => {
        click(card, /Green/, "checkbox");
        click(card, /Orange/, "checkbox");
        click(card, "Send");
      },
    ],
    [
      "several questions",
      questionRequest(),
      "Question from",
      (card) => {
        click(card, /Ports/, "radio");
        click(card, /Lint/, "checkbox");
        click(card, "Send answers");
      },
      (card) => {
        click(card, /Ports/, "radio");
        click(card, /Lint/, "checkbox");
        click(card, "Send");
      },
    ],
    [
      "a permission",
      approvalRequest(),
      "Permission for",
      (card) => click(card, "Allow"),
      (card) => click(card, "Allow"),
    ],
    [
      "a refusal",
      approvalRequest(),
      "Permission for",
      (card) => click(card, "Deny"),
      (card) => click(card, "Deny"),
    ],
    [
      "trust",
      trustRequest(),
      "Trust question from",
      (card) => click(card, "Trust"),
      (card) => click(card, "Trust"),
    ],
    ...["Give the secret", "Decline"].map((name): [string, Request, string, Press, Press] => {
      const press: Press = (card) => {
        const field = card.getByLabelText<HTMLInputElement>("API key for staging");
        fireEvent.input(field, { target: { value: "sample-value" } });
        if (name === "Decline") click(card, name);
        else fireEvent.click(card.getAllByRole("button").at(-1)!);
      };
      return [`a secret, ${name}`, secretRequest(), "Secret for", press, press];
    }),
  ];
  test.each(cases)("%s", async (_, request, words, inThread, inChat) => {
    const expected = await fromThread(request, inThread);
    const { answer } = await open(sourceOf(request));
    const card = within(await findChatCard(`${words} the thread Choose the colours`));
    await waitFor(() => expect(card.queryByText("Loading the request…")).toBeNull());
    inChat(card);
    await waitFor(() => expect(answer).toHaveBeenCalled());
    expect(answer.mock.calls).toEqual(expected);
    expect(answer).toHaveBeenCalledTimes(1);
  });
});

describe("a question", () => {
  test("becomes two lines that open to all that was asked", async () => {
    const { user, source } = await open();
    const root = await findChatCard(colours);
    await user.click(pressed(colours, "Blue"));
    await waitFor(() => expect(stateOf(colours)).toBe("answered"));
    expect(chatCard(colours)).toBe(root);
    const line = await inChatCard(colours).findByRole("button", { name: /buttons\? ?Blue$/ });
    await waitFor(() => expect(document.activeElement).toBe(line));
    expect(line.getAttribute("aria-expanded")).toBe("false");
    await user.keyboard("{Enter}");
    expect(line.getAttribute("aria-expanded")).toBe("true");
    const rows = inChatCard(colours).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "1BlueRecommendedAs in the rest of the app",
      "2GreenEasier to see outside",
      "3Orange",
    ]);
    expect(rows.map((row) => within(row).queryByLabelText("Chosen") !== null)).toEqual([
      true,
      false,
      false,
    ]);
    await user.click(pressed(colours, "Open thread"));
    expect(currentView(getHistory())).toEqual({ ...place, thread: idOf("colours") });
    expect(source.getState()!.sessions.find(({ id }) => id === "colours")!.state).toBe("working");
  });

  test("tells the advice and the explanation of a choice", async () => {
    await open();
    await findChatCard(colours);
    expect(
      inChatCard(colours).getByRole("button", {
        name: "Blue",
        description: "Recommended. As in the rest of the app",
      }),
    ).toBeTruthy();
    expect(inChatCard(colours).queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  test("that is sent shows it, and the other choices cannot be pressed meanwhile", async () => {
    const { user, answer } = await open();
    const reply = deferred<ReturnType<typeof done>>();
    answer.mockReturnValue(reply.promise);
    await findChatCard(colours);
    await user.click(pressed(colours, "Green"));
    expect(pressed(colours, "Green").getAttribute("aria-busy")).toBe("true");
    await user.click(pressed(colours, "Orange"));
    await user.click(pressed(colours, "Green"));
    expect(answer).toHaveBeenCalledTimes(1);
    await act(async () => reply.resolve(done()));
  });

  test("keeps half-written words in the chat and in the thread, and a choice leaves them in the thread's box", async () => {
    const { user, answer } = await open();
    await findChatCard(colours);
    await user.click(pressed(colours, "Write another answer"));
    const field = () => inChatCard(colours).getByRole("textbox", { name: "Your answer" });
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await user.type(field(), "Pur");
    act(() => showView({ ...place, thread: idOf("colours") }));
    await waitFor(() => expect(requestCard("colours")).toBeTruthy());
    const there = within(requestCard("colours")!).getByRole<HTMLTextAreaElement>("textbox", {
      name: "Your answer",
    });
    expect(there.value).toBe("Pur");
    fireEvent.change(there, { target: { value: "Purple" } });
    expect(field()).toHaveProperty("value", "Purple");
    await user.click(pressed(colours, "Green"));
    expect(answer.mock.calls[0]![2]).toEqual({
      kind: "question",
      answers: [{ chosen: ["Green"], written: null }],
    });
    await waitFor(() => expect(requestCard("colours")).toBeNull());
    expect(stateOf(colours)).toBe("answered");
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Reply in the thread" })).toHaveProperty(
        "value",
        "Purple",
      ),
    );
  });
});

describe("the keyboard", () => {
  test("numbers and arrows mark a choice, Tab leaves the choices, and Enter answers", async () => {
    const { user, answer } = await open();
    const card = await findChatCard(colours);
    const focused = () => document.activeElement;
    act(() => card.focus());
    await user.keyboard("{Enter}9");
    expect(focused()).toBe(card);
    await user.keyboard("2");
    expect(focused()).toBe(pressed(colours, "Green"));
    for (const [key, name] of [
      ["{ArrowDown}", "Orange"],
      ["{ArrowDown}", "Orange"],
      ["{ArrowUp}", "Green"],
      ["{Home}", "Blue"],
      ["{ArrowUp}", "Blue"],
      // Ctrl and a number goes to a session of the list, which has no third one here.
      ["{Control>}3{/Control}", "Blue"],
      ["{End}", "Orange"],
      ["{Escape}", "Orange"],
      ["{Alt>}1{/Alt}", "Orange"],
    ] as const) {
      await user.keyboard(key);
      expect(focused()).toBe(pressed(colours, name));
    }
    await user.tab();
    expect(focused()).toBe(pressed(colours, "Write another answer"));
    await user.tab();
    expect(focused()).toBe(pressed(colours, "Open thread"));
    await user.tab();
    expect(focused()).toBe(pressed(colours, "Later"));
    act(() => card.focus());
    await user.keyboard("{ArrowDown}");
    expect(focused()).toBe(pressed(colours, "Blue"));
    expect(answer).not.toHaveBeenCalled();
    await user.keyboard("2{Enter}");
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0]![2]).toMatchObject({ answers: [{ chosen: ["Green"] }] });
  });

  test("a number in the message box or in the card's own field is text", async () => {
    const { user, answer } = await open();
    await findChatCard(colours);
    await user.type(chatBox(), "2");
    expect(chatBox().value).toBe("2");
    await user.click(pressed(colours, "Write another answer"));
    const field = inChatCard(colours).getByRole("textbox", { name: "Your answer" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    await user.keyboard("1");
    expect(field).toHaveProperty("value", "1");
    expect(answer).not.toHaveBeenCalled();
  });

  test("a key that an input method composes with marks nothing", async () => {
    await open();
    const card = await findChatCard(colours);
    act(() => card.focus());
    fireEvent.keyDown(card, { key: "2", isComposing: true });
    expect(document.activeElement).toBe(card);
  });

  test("ten choices have nine numbers", async () => {
    const optionOf = (letter: string) => ({ label: `Colour ${letter}`, description: null });
    const options = [optionOf("a"), ..."b c d e f g h i j".split(" ").map(optionOf)] as const;
    const [question] = colourQuestion.questions;
    await open(sourceOf({ ...colourQuestion, questions: [{ ...question!, options }] }));
    await findChatCard(colours);
    expect(pressed(colours, "Colour i").textContent).toBe("9Colour i");
    expect(pressed(colours, "Colour j").textContent).toBe("Colour j");
  });
});

describe("a press leaves the focus", () => {
  test("in the review that Look opens, where a number is text and answers nothing", async () => {
    resetReviews();
    onTestFinished(resetReviews);
    const { user, source } = await open();
    const call = vi.spyOn(source.missions!, "call");
    vi.spyOn(source, "readPicture").mockResolvedValue(ok("data:image/png,"));
    await findChatCard(coordinator);
    await user.click(await inChatCard(coordinator).findByRole("button", { name: "Look" }));
    const review = within(await screen.findByRole("dialog", { name: "Pairing a phone" }));
    await user.click(await review.findByRole("button", { name: "Mark a place" }));
    const field = await review.findByRole("textbox", { name: "What should be different here?" });
    await user.click(field);
    expect(document.activeElement).toBe(field);
    await user.keyboard("1{Enter}");
    expect(field).toHaveProperty("value", expect.stringContaining("1"));
    expect(call).not.toHaveBeenCalledWith("missions.answer", expect.anything());
  });

  test("in the menu of how far a yes reaches", async () => {
    const { user, answer } = await open();
    await findChatCard(windows);
    const line = await inChatCard(windows).findByRole("combobox", {
      name: "How far this reaches",
    });
    await user.pointer({ target: line, keys: "[MouseLeft>]" });
    const menu = await screen.findByRole("listbox");
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    await user.pointer({ target: line, keys: "[/MouseLeft]" });
    expect(menu.contains(document.activeElement)).toBe(true);
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(line.textContent).toBe("For the rest of this session"));
    expect(answer).not.toHaveBeenCalled();
  });
});

describe("a press that was meant for something else", () => {
  beforeEach(useFastClock);
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  test("counts only once the card stands still, and a new card takes no focus", async () => {
    const source = sourceOf(undefined, ({ sample }) => {
      sample.sessions = sample.sessions.map((row) =>
        row.id === "colours"
          ? session("colours", { mission: row.mission!, title: row.title })
          : row,
      );
      sample.timelines.colours = [];
    });
    const { user, answer } = await open(source, { settled: false });
    await user.type(chatBox(), "Half a");
    await wait(settleTime);
    ask(source, "colours", colourQuestion);
    await findChatCard(colours);
    expect(document.activeElement).toBe(chatBox());
    await user.keyboard(" sentence");
    expect(chatBox().value).toBe("Half a sentence");
    fireEvent.click(pressed(colours, "Green"));
    act(() => pressed(colours, "Green").focus());
    fireEvent.click(document.activeElement!);
    expect(answer).not.toHaveBeenCalled();
    await wait(settleTime);
    fireEvent.click(pressed(colours, "Green"));
    expect(answer).toHaveBeenCalledTimes(1);
  });

  test("a double click on the first of two cards never answers the second", async () => {
    const { answer } = await open(sourceOf(approvalRequest("second")), { settled: false });
    const second = "Permission for the thread Choose the colours";
    await findChatCard(second);
    await wait(settleTime);
    fireEvent.click(pressed(windows, "Allow"));
    fireEvent.click(pressed(windows, "Allow"));
    await waitFor(() => expect(queryChatCard(windows)).toBeNull());
    fireEvent.click(pressed(second, "Allow"));
    expect(answer.mock.calls.map(([id]) => id)).toEqual(["windows"]);
    await wait(settleTime);
    fireEvent.click(pressed(second, "Allow"));
    expect(answer.mock.calls.map(([id]) => id)).toEqual(["windows", "colours"]);
  });
});

describe("a card that ends", () => {
  test("after an answer elsewhere shows that answer", async () => {
    const { source } = await open();
    await findChatCard(colours);
    await act(async () => {
      await source.answer("colours", "colour", {
        kind: "question",
        answers: [{ chosen: ["Orange"], written: "The bright one" }],
      });
    });
    expect(await inChatCard(colours).findByText("Orange, The bright one")).toBeTruthy();
    expect(inChatCard(colours).queryByRole("alert")).toBeNull();
  });

  test("without an answer says that it is closed", async () => {
    const { source, user } = await open();
    await findChatCard(colours);
    await act(async () => {
      await source.answer("colours", "colour", { kind: "question", answers: null });
    });
    expect(await inChatCard(colours).findByText("Closed")).toBeTruthy();
    expect(chatCard(colours).querySelector('[data-mark="closed"]')).toBeTruthy();
    await user.click(inChatCard(colours).getByRole("button", { expanded: false }));
    expect(inChatCard(colours).getByText("Closed without an answer")).toBeTruthy();
  });

  test("because its turn was stopped or its thread was resolved is closed, too", async () => {
    const { source } = await open();
    await findChatCard(colours);
    const item = (await source.fetchTimeline("colours")).items[0]!;
    act(() => {
      source.write("colours", { ...item, outcome: "cancelled" } as never);
      const at = { archivedAt: Date.now(), state: "done" } as const;
      source.put({ sessions: [{ ...fieldsOf(source, "colours"), ...at } as Session] });
    });
    expect(await inChatCard(colours).findByText("Closed")).toBeTruthy();
    expect(inChatCard(colours).queryByRole("button", { name: "Green" })).toBeNull();
  });

  test("leaves nothing when it was a permission, and the message box has the focus", async () => {
    const { user } = await open();
    await findChatCard(windows);
    await user.click(pressed(windows, "Allow"));
    await waitFor(() => expect(queryChatCard(windows)).toBeNull());
    expect(document.activeElement).toBe(chatBox());
    expect(stateOf(colours)).toBe("open");
  });

  test("leaves the focus alone that the person moved while the answer was sent", async () => {
    const { user, answer, source } = await open();
    const reply = deferred<ReturnType<typeof done>>();
    answer.mockReturnValueOnce(reply.promise);
    await findChatCard(colours);
    await user.click(pressed(colours, "Green"));
    const search = await screen.findByRole("searchbox", { name: "Search threads" });
    act(() => search.focus());
    await act(async () => {
      reply.resolve(done());
      const { state: _state, ...fields } = fieldsOf(source, "colours") as Session;
      source.put({ sessions: [session("colours", { ...fields, state: "working" } as never)] });
    });
    await waitFor(() => expect(stateOf(colours)).toBe("answered"));
    expect(document.activeElement).toBe(search);
  });

  test("stands in no archived project", async () => {
    const { source } = await open();
    await findChatCard(colours);
    await act(async () => {
      await source.missions!.call("missions.archive", { id: missionId, archived: true });
    });
    expect(document.querySelector('[data-card-state="open"]')).toBeNull();
    await act(async () => {
      await source.missions!.call("missions.archive", { id: missionId, archived: false });
    });
    expect(stateOf(colours)).toBe("open");
  });
});

describe("when it does not work", () => {
  test("a refusal shows the words of the server, and another press can answer", async () => {
    const { user, answer } = await open();
    answer.mockResolvedValueOnce(failed("The project is paused.", errorCode.invalidParams));
    await findChatCard(colours);
    await user.click(pressed(colours, "Green"));
    expect((await inChatCard(colours).findByRole("alert")).textContent).toBe(
      "The project is paused.",
    );
    await user.click(pressed(colours, "Orange"));
    expect(answer).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(stateOf(colours)).toBe("answered"));
  });

  test("a connection that is lost before the reply sends nothing a second time", async () => {
    const { user, source, answer } = await open();
    const reply = deferred<ReturnType<typeof failure>>();
    answer.mockReturnValue(reply.promise);
    await findChatCard(colours);
    await user.click(pressed(colours, "Green"));
    act(() => source.disconnect());
    await act(async () => reply.resolve(failed("The connection was lost.", "uncertain")));
    act(() => source.reconnect());
    expect(answer).toHaveBeenCalledTimes(1);
    expect(stateOf(colours)).toBe("open");
  });

  test("while its computer is away only the thread can be opened", async () => {
    const { user, source, answer } = await open();
    await findChatCard(colours);
    await waitFor(() => expect(pressed(colours, "Green")).toBeTruthy());
    act(() => source.disconnect());
    expect(inChatCard(colours).getByText("Which colour for the buttons?")).toBeTruthy();
    await user.click(pressed(colours, "Green"));
    expect(pressed(colours, "Later")).toHaveProperty("disabled", true);
    expect(answer).not.toHaveBeenCalled();
    act(() => source.reconnect());
    letCardsSettle();
    await user.click(pressed(colours, "Green"));
    expect(answer).toHaveBeenCalledTimes(1);
  });

  test("words that cannot be read leave a way to try again and to the thread", async () => {
    const source = sourceOf();
    const read = source.requestDetails;
    let isBroken = true;
    source.requestDetails = async (...asked) => {
      if (isBroken) return failed("Lost");
      return read(...asked);
    };
    const { user } = await open(source);
    await findChatCard(colours);
    const again = await inChatCard(colours).findByRole("button", { name: "Try again" });
    expect(pressed(colours, "Open thread")).toBeTruthy();
    isBroken = false;
    await user.click(again);
    expect(await inChatCard(colours).findByText("Which colour for the buttons?")).toBeTruthy();
  });
});

describe("Later", () => {
  const counts = () => [
    screen.getByRole("tab", { name: /^Threads/ }).getAttribute("aria-label") ??
      screen.getByRole("tab", { name: /^Threads/ }).textContent,
    screen
      .getByRole("navigation", { name: "Projects" })
      .querySelector("[aria-current]")
      ?.getAttribute("aria-description"),
  ];

  function restart() {
    cleanup();
    vi.restoreAllMocks();
  }

  test("is one line that stays after a restart, sends nothing and changes no number", async () => {
    const { user, source, answer } = await open();
    await findChatCard(colours);
    const before = counts();
    const call = vi.spyOn(source.missions!, "call");
    await user.click(pressed(colours, "Later"));
    expect(document.activeElement).toBe(chatBox());
    const line = () => pressed(colours, /^Later ?Which colour for the buttons\?$/);
    expect(line()).toBeTruthy();
    expect(counts()).toEqual(before);
    expect(answer).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    restart();

    const again = await open();
    await findChatCard(colours);
    expect(stateOf(colours)).toBe("away");
    await again.user.click(inChatCard(colours).getByRole("button", { name: /^Later/ }));
    expect(stateOf(colours)).toBe("open");
    expect(document.activeElement).toBe(chatCard(colours));
  });

  test("ends with an answer from elsewhere, and what the thread asks next is open", async () => {
    const { user, source } = await open();
    await findChatCard(colours);
    await user.click(pressed(colours, "Later"));
    await act(async () => {
      await source.answer("colours", "colour", {
        kind: "question",
        answers: [{ chosen: ["Green"], written: null }],
      });
    });
    expect(await inChatCard(colours).findByText("Green")).toBeTruthy();
    ask(source, "colours", { ...colourQuestion, id: "second" });
    await waitFor(() => expect(screen.getAllByRole("group", { name: colours })).toHaveLength(2));
    expect(
      screen.getAllByRole("group", { name: colours }).map((card) => card.dataset.cardState),
    ).toEqual(["answered", "open"]);
  });

  test("puts away an ask, whose words stay", async () => {
    const { user } = await open();
    await findChatCard(coordinator);
    const field = () =>
      inChatCard(coordinator).getByRole("textbox", { name: "What should be different?" });
    await user.type(field(), "Bigger");
    await user.click(pressed(coordinator, "Later"));
    await user.click(pressed(coordinator, /^Later/));
    expect(field()).toHaveProperty("value", "Bigger");
  });
});

test("what is kept holds no word of a question or an answer", async () => {
  const { user } = await open();
  await findChatCard(colours);
  await user.click(pressed(colours, "Green"));
  await waitFor(() => expect(stateOf(colours)).toBe("answered"));
  await user.click(pressed(windows, "Later"));
  await user.click(pressed(coordinator, "Later"));
  const kept = localStorage.getItem(keptCardsKey)!;
  expect(JSON.parse(kept)["local/chat"]).toHaveLength(3);
  for (const word of ["Green", "buttons", "certutil", "installer", "Pairing", "Look"])
    expect(kept).not.toContain(word);
});

test("an answer is there after a restart, read from the conversation of the thread", async () => {
  const source = sourceOf();
  const { user } = await open(source);
  await findChatCard(colours);
  await user.click(pressed(colours, "Green"));
  await waitFor(() => expect(stateOf(colours)).toBe("answered"));
  cleanup();
  const { getConnection, subscribeConnection } = createAgentSource({ sessions: [] });
  const again = { ...source, getConnection, subscribeConnection };
  const read = vi.spyOn(again, "fetchTimeline");
  await open(again);
  expect(await inChatCard(colours).findByText("Green")).toBeTruthy();
  expect(read.mock.calls.filter(([id]) => id === "colours")).toHaveLength(1);
});

describe("what the coordinator asks", () => {
  const withAsk = (fields: object) =>
    sourceOf(undefined, ({ mission }) => {
      mission.asks = [
        {
          id: idOf("month"),
          kind: "question",
          text: "Which month should it open with?",
          choices: ["The one of today", "March"],
          blocks: true,
          part: null,
          session: null,
          item: null,
          at: Date.now(),
          ...fields,
        },
      ] as typeof mission.asks;
    });
  const answered = (call: ReturnType<typeof vi.fn>) =>
    call.mock.calls.filter(([method]) => method === "missions.answer").map(([, params]) => params);
  const base = { id: missionId, ask: idOf("month") };

  test("is answered with one press, and unsent words go to the message box of the chat", async () => {
    const { user, source } = await open(withAsk({}));
    const call = vi.spyOn(source.missions!, "call");
    await findChatCard(coordinator);
    expect(inChatCard(coordinator).queryByRole("button", { name: /^Open/ })).toBeNull();
    const field = inChatCard(coordinator).getByRole("textbox", { name: "Your answer" });
    await user.type(field, "Or April");
    await user.click(pressed(coordinator, "March"));
    await waitFor(() => expect(queryChatCard(coordinator)).toBeNull());
    expect(answered(call as never)).toEqual([{ ...base, text: "March" }]);
    await waitFor(() => expect(chatBox().value).toBe("Or April"));
  });

  test("takes written words, which leave the box alone", async () => {
    const { user, source } = await open(withAsk({ choices: [] }));
    const call = vi.spyOn(source.missions!, "call");
    await findChatCard(coordinator);
    const field = inChatCard(coordinator).getByRole("textbox", { name: "Your answer" });
    await user.type(field, "April{Enter}");
    await waitFor(() => expect(queryChatCard(coordinator)).toBeNull());
    expect(answered(call as never)).toEqual([{ ...base, text: "April" }]);
    expect(chatBox().value).toBe("");
  });

  test("keeps what was written while the person is in another project", async () => {
    const { user } = await open(withAsk({}));
    await findChatCard(coordinator);
    const field = () => inChatCard(coordinator).getByRole("textbox", { name: "Your answer" });
    await user.type(field(), "Or April");
    act(() => showView({ kind: "session", id: "mine" }));
    act(() => showView(place));
    await findChatCard(coordinator);
    expect(field()).toHaveProperty("value", "Or April");
  });

  test("a refusal leaves the card with the reason", async () => {
    const { user, source } = await open(withAsk({}));
    vi.spyOn(source.missions!, "call").mockRejectedValueOnce(new Error("It is paused."));
    await findChatCard(coordinator);
    await user.click(pressed(coordinator, "March"));
    expect(await inChatCard(coordinator).findByText(/It is paused\./)).toBeTruthy();
    expect(pressed(coordinator, "March").getAttribute("aria-disabled")).toBeNull();
  });
});

describe("who asks", () => {
  test("a subagent of a thread is named, and its thread opens", async () => {
    const source = sourceOf(undefined, ({ sample }) => {
      const helper = {
        title: "Compare the grounds",
        parent: "laptop",
        mission: { id: missionId, part: idOf("laptop") },
      };
      sample.sessions.push(needing("helper", "question", Date.now(), helper, colourQuestion));
      Object.assign(sample.timelines, { helper: [openItem(colourQuestion)] });
    });
    const { user } = await open(source);
    const name = "Question from the thread Laptop between two networks";
    expect(within(await findChatCard(name)).getByText("Asked by Compare the grounds")).toBeTruthy();
    await user.click(pressed(name, "Open thread"));
    expect(currentView(getHistory())).toEqual({ ...place, thread: idOf("laptop") });
  });

  test("a session without a thread is named by its title and opens", async () => {
    const source = sourceOf(undefined, ({ sample }) => {
      const helper = { title: "Compare the grounds", parent: "chat", mission: { id: missionId } };
      sample.sessions.push(needing("helper", "question", Date.now(), helper, colourQuestion));
      Object.assign(sample.timelines, { helper: [openItem(colourQuestion)] });
    });
    const { user, answer } = await open(source);
    const name = "Question from Compare the grounds";
    await findChatCard(name);
    const pane = within(screen.getByRole("complementary", { name: "Project pane" }));
    await user.click(pane.getByRole("button", { name: /^Compare the grounds/ }));
    await waitFor(() => expect(document.activeElement).toBe(chatCard(name)));
    await user.click(pressed(name, "Green"));
    expect(answer.mock.calls[0]!.slice(0, 2)).toEqual(["helper", "colour"]);
    await waitFor(() => expect(stateOf(name) ?? "gone").not.toBe("open"));
  });

  test("the coordinator's own request stands above the message box and not among the messages", async () => {
    const { user, source } = await open();
    await findChatCard(colours);
    ask(source, "chat", approvalRequest("own"));
    await waitFor(() => expect(requestCard("chat")).toBeTruthy());
    expect(document.querySelectorAll('[data-chat-card*="own"]')).toHaveLength(0);
    const pane = within(screen.getByRole("complementary", { name: "Project pane" }));
    await user.click(pane.getByRole("button", { name: /^The coordinator asks for something/ }));
    await waitFor(() => expect(document.activeElement).toBe(requestCard("chat")));
  });
});

test("the pane has no card, and lines only for what is not in its list", async () => {
  await open();
  await findChatCard(colours);
  const pane = within(screen.getByRole("complementary", { name: "Project pane" }));
  const needs = within(pane.getByRole("region", { name: "Needs you" }));
  expect(needs.getAllByRole("button").map(({ textContent }) => textContent)).toEqual([
    expect.stringMatching(/^Look at “Pairing a phone”/),
  ]);
  for (const name of ["Allow", "Looks good", "Green"])
    expect(pane.queryByRole("button", { name })).toBeNull();
});

test("without a chat the pane answers everything", async () => {
  const source = sourceOf(undefined, ({ sample }) => {
    sample.sessions = sample.sessions.filter(({ id }) => id !== "chat");
  });
  const { user } = renderApp({ source });
  const answer = vi.spyOn(source, "answer");
  act(() => showView(place));
  await user.click((await screen.findAllByRole("button", { name: "Allow" }))[0]!);
  expect(answer.mock.calls[0]!.slice(0, 2)).toEqual(["windows", "certificate"]);
  expect(await screen.findByRole("button", { name: "Looks good" })).toBeTruthy();
});

test("a new card is announced once, and those that were there are not", async () => {
  const { source } = await open();
  await findChatCard(colours);
  const said = () =>
    [...document.querySelectorAll('[data-conversation="chat"] [aria-live="polite"] p')].map(
      ({ textContent }) => textContent,
    );
  expect(said()).not.toContain(colours);
  ask(source, "invite", approvalRequest("invite"));
  const name = "Permission for the thread Invite a friend by link";
  await findChatCard(name);
  expect(said().filter((text) => text === name)).toHaveLength(1);
});

test("a request makes no notice while a part of its card can be read", async () => {
  useFastClock();
  const observed = new Map<Element, (isIn: boolean) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      #tell: IntersectionObserverCallback;
      constructor(tell: IntersectionObserverCallback) {
        this.#tell = tell;
      }
      observe(target: Element) {
        observed.set(target, (isIntersecting) =>
          this.#tell([{ isIntersecting, target } as IntersectionObserverEntry], this as never),
        );
      }
      unobserve() {}
      disconnect() {}
      takeRecords = () => [];
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  writeSavedSetting("notify.asked", false);
  type Listener = Parameters<Source["subscribeNotifications"]>[0];
  let receive: Listener = () => {};
  const show = vi.fn<DesktopNotifications["show"]>(() => new Promise(() => {}));
  const close = vi.fn<DesktopNotifications["close"]>();
  const nothing = () => () => {};
  const source = {
    ...sourceOf(undefined, ({ sample }) => {
      sample.sessions = sample.sessions.map((row) => ({ ...row, unread: true }));
    }),
    subscribeNotifications: (listener: Listener) => {
      receive = listener;
      return () => {};
    },
  };
  const desktop = {
    notifications: {
      supported: async () => true,
      focused: async () => true,
      show,
      close,
      setBadge: async () => false,
      onFocusChange: nothing,
      onClick: nothing,
    },
  };
  const { user } = await open(source, { desktop });
  const card = await findChatCard(colours);
  const scroll = (isIn: boolean) => act(() => observed.get(card)!(isIn));
  let sent = 0;
  /** The notices that the request of the thread makes. */
  const notices = async () => {
    show.mockClear();
    const request = { id: "colour", kind: "question" };
    act(() =>
      receive(
        { id: `n${++sent}`, session: "colours", cause: "needs-you", request, at: sent },
        false,
      ),
    );
    await act(() => vi.advanceTimersByTimeAsync(150));
    return show.mock.calls.map(([{ key }]) => key);
  };
  scroll(true);
  expect(await notices()).toEqual([]);
  scroll(false);
  expect(await notices()).toEqual(["local/colours"]);
  close.mockClear();
  scroll(true);
  expect(close).toHaveBeenCalledWith("local/colours");
  expect(source.getState()!.sessions.find(({ id }) => id === "colours")!.unread).toBe(true);
  await user.click(pressed(colours, "Later"));
  expect(await notices()).toEqual(["local/colours"]);
});

describe("an answer that names the thread of a card", () => {
  const turn = { model: null, effort: null };
  const answers = (text: string) =>
    ({ kind: "agent", author: "Sample agent", model: null, streaming: false, text }) as const;
  const say = (source: Source, id: string, item: object) =>
    act(() => void source.write("chat", { id, time: Date.now(), ...item } as never));
  const link = `[Choose the colours](thread:${idOf("colours")})`;
  const askHowItStands = async (source: Source, n: number) => {
    say(source, `q${n}`, { kind: "user", text: `How do things stand, ${n}?`, turn });
    say(source, `a${n}`, answers(`List ${n}: ${link}`));
    await screen.findByText(new RegExp(`^List ${n}:`));
  };
  const sayGood = async (source: Source) => {
    say(source, "good", answers("Good."));
    await screen.findByText("Good.");
  };
  const question = (n: number) => screen.getByText(`How do things stand, ${n}?`);
  const list = (n: number) => screen.getByText(new RegExp(`^List ${n}:`));
  const isBelow = (element: Element) =>
    !!(element.compareDocumentPosition(chatCard(colours)) & Node.DOCUMENT_POSITION_FOLLOWING);
  const works = (source: Source, state: Session["state"]) =>
    act(() => source.put({ sessions: [{ ...fieldsOf(source, "chat"), state } as Session] }));

  test("has it below, where it stays once it is answered, also after a restart", async () => {
    const { user, source } = await open();
    await findChatCard(colours);
    await askHowItStands(source, 1);
    expect(isBelow(list(1))).toBe(true);
    letCardsSettle();
    await user.click(pressed(colours, "Blue"));
    await waitFor(() => expect(stateOf(colours)).toBe("answered"));
    act(() => chatBox().focus());
    await askHowItStands(source, 2);
    const expectSamePlace = () => {
      expect(isBelow(list(1))).toBe(true);
      expect(isBelow(question(2))).toBe(false);
    };
    expectSamePlace();
    cleanup();
    const { getConnection, subscribeConnection } = createAgentSource({ sessions: [] });
    await open({ ...source, getConnection, subscribeConnection });
    await findChatCard(colours);
    expectSamePlace();
  });

  test("leaves it in its place while the person writes in it", async () => {
    const { user, source, answer } = await open();
    await findChatCard(colours);
    await user.click(pressed(colours, "Write another answer"));
    const field = () => inChatCard(colours).getByRole("textbox", { name: "Your answer" });
    await user.type(field(), "Pur");
    await askHowItStands(source, 1);
    expect(isBelow(question(1))).toBe(false);
    expect(document.activeElement).toBe(field());
    await user.keyboard("ple");
    expect(field()).toHaveProperty("value", "Purple");
    await user.click(pressed(colours, "Send"));
    expect(answer).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(stateOf(colours)).toBe("answered"));
    act(() => chatBox().focus());
    await sayGood(source);
    expect(isBelow(question(1))).toBe(false);
  });

  test("gets it with the next change after the person wrote in it", async () => {
    const { user, source } = await open();
    await findChatCard(colours);
    await user.click(pressed(colours, "Write another answer"));
    await askHowItStands(source, 1);
    act(() => chatBox().focus());
    expect(isBelow(question(1))).toBe(false);
    await sayGood(source);
    expect(isBelow(screen.getByText("Good."))).toBe(true);
  });

  describe("and the place of the reader", () => {
    const viewHeight = 500;
    const region = () => screen.getByRole("region", { name: "Conversation" });
    const top = (element: Element) => element.getBoundingClientRect().top;

    /** Draws each message 100 px high and the card as high as given, in a view of 500 px. */
    function drawRows(cardHeight: number) {
      const tops = new WeakMap<Element, number>();
      const unit = "[data-seq], [data-card-slot]";
      const isRegion = (one: Element) => one.getAttribute("aria-label") === "Conversation";
      const heightOf = (one: Element) => {
        const isCard = one.getAttribute("data-card-slot")?.includes("colour");
        return isCard ? cardHeight : one.matches("[data-seq]") ? 100 : 0;
      };
      const sum = (units: Iterable<Element>) =>
        [...units].reduce((total, one) => total + heightOf(one), 0);
      const contentOf = (one: Element) => sum(one.querySelectorAll(unit));
      const define = (name: string, descriptor: PropertyDescriptor) => {
        const before = Object.getOwnPropertyDescriptor(Element.prototype, name)!;
        Object.defineProperty(Element.prototype, name, { configurable: true, ...descriptor });
        onTestFinished(() => void Object.defineProperty(Element.prototype, name, before));
      };
      define("clientHeight", {
        get(this: Element) {
          return isRegion(this) ? viewHeight : 0;
        },
      });
      define("scrollHeight", {
        get(this: Element) {
          return isRegion(this) ? contentOf(this) : 0;
        },
      });
      define("scrollTop", {
        get(this: Element) {
          return Math.min(tops.get(this) ?? 0, Math.max(0, contentOf(this) - viewHeight));
        },
        set(this: Element, value: number) {
          const end = Math.max(0, contentOf(this) - viewHeight);
          tops.set(this, Math.min(Math.max(0, value), end));
        },
      });
      define("getBoundingClientRect", {
        value(this: Element) {
          const view = this.closest('[aria-label="Conversation"]');
          if (!view) return new DOMRect();
          if (view === this) return new DOMRect(0, 0, 700, viewHeight);
          const own = this.closest(unit);
          const before = [...view.querySelectorAll(unit)].filter(
            (one) =>
              !one.contains(this) &&
              one.compareDocumentPosition(this) & Node.DOCUMENT_POSITION_FOLLOWING,
          );
          const height = own ? heightOf(own) : contentOf(this);
          return new DOMRect(0, sum(before) - view.scrollTop, 700, height);
        },
      });
    }

    async function openLongChat(cardHeight: number) {
      drawRows(cardHeight);
      const source = sourceOf(undefined, ({ sample }) => {
        const messages = Array.from({ length: 30 }, (_, index) => ({
          id: `m${index}`,
          kind: "user",
          text: `Message ${index}`,
          turn,
          time: Date.now() - 1000 + index,
        }));
        sample.timelines = {
          ...sample.timelines,
          chat: [...sample.timelines!.chat!, ...(messages as never[])],
        };
      });
      await open(source);
      await screen.findByText("Message 29");
      await findChatCard(colours);
      return source;
    }

    function scrollBy(distance: number) {
      fireEvent.wheel(region(), { deltaY: distance });
      region().scrollTop += distance;
      fireEvent.scroll(region());
    }

    /** The coordinator names the thread, and ends its turn later. */
    async function answersWithList(source: Source, meanwhile: () => void) {
      works(source, "working");
      await askHowItStands(source, 1);
      meanwhile();
      works(source, "done");
      expect(isBelow(list(1))).toBe(true);
    }

    test.each([
      ["whole", 200, viewHeight - 200],
      ["from its top when it is higher than the view", 800, 0],
    ])("shows the card at the end, %s", async (_, height, expected) => {
      const source = await openLongChat(height);
      await answersWithList(source, () => expect(top(list(1))).toBe(viewHeight - 100));
      expect(top(chatCard(colours))).toBe(expected);
    });

    test.each([
      ["above it", 150, /^The new pairing/],
      ["below it, when the card is the first in view", 0, "Message 0"],
      ["below it, when the card is cut", -60, "Message 0"],
    ])("keeps the text on the screen %s", async (_, cardTop, text) => {
      const source = await openLongChat(200);
      scrollBy(top(chatCard(colours)) - cardTop);
      expect(top(chatCard(colours))).toBe(cardTop);
      const row = screen.getByText(text).closest("[data-seq]")!;
      const before = top(row);
      await answersWithList(source, () => expect(top(row)).toBe(before));
      expect(top(row)).toBe(before);
      expect(top(chatCard(colours))).toBeGreaterThan(viewHeight);
    });

    describe.each(["Balanced", "Minimal"] as const)(
      "stays when the coordinator works again before its next item is here, in %s,",
      (mode) => {
        test.each([
          ["at the end", 0],
          ["further up, with the card on the screen", 60],
        ])("%s", async (_, distance) => {
          act(() => writeSavedSetting("reader.mode", mode));
          const source = await openLongChat(200);
          await askHowItStands(source, 1);
          if (distance) scrollBy(-distance);
          const expectSamePlace = () => {
            expect(isBelow(list(1))).toBe(true);
            expect(top(list(1))).toBe(viewHeight - 300 + distance);
            expect(top(chatCard(colours))).toBe(viewHeight - 200 + distance);
          };
          expectSamePlace();
          works(source, "working");
          expectSamePlace();
          say(source, "checks", { kind: "user", text: "Checks", turn, automatic: "watch" });
          await screen.findByText("Checks");
          expect(isBelow(list(1))).toBe(true);
          const added = distance ? 0 : 100;
          expect(top(list(1))).toBe(viewHeight - 300 + distance - added);
        });
      },
    );
  });
});
