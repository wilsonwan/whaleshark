import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  answerAttachmentsFeature,
  type Attachment,
  errorCode,
  maxWrittenLength,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { sessionDraft } from "../composer";
import { type Request, requestCard, settleTime } from "../requests";
import { failed, type Outcome, type Session } from "../sessions";
import { agentWith, allCapabilities, createAgentSource, deferred } from "../test/agents";
import { createMockSource, renderApp, showView } from "../test/app";
import { letCardsSettle, queryChatCard } from "../test/cards";
import { useFastClock } from "../test/fast-clock";
import { colourQuestion, friendsAsked, missionId } from "../test/missions";
import { approvalRequest, questionRequest } from "../test/requests";
import { openItem } from "../test/sessions";

const place = { kind: "mission", machine: "local", id: missionId } as const;
const beside = { ...place, thread: "colours".padEnd(22, "_") };
const page = { kind: "session", id: "colours" } as const;
const chatCard = "Question from the thread Choose the colours";

const [colour] = colourQuestion.questions;
const several = {
  ...colourQuestion,
  questions: [{ ...colour!, multiple: true }],
} satisfies Request;
const ownWordsOnly = {
  ...colourQuestion,
  questions: [{ ...colour!, options: [] }],
} satisfies Request;
const choicesOnly = {
  ...colourQuestion,
  questions: [{ ...colour!, written: false }],
} satisfies Request;

const plan: Attachment = { id: "plan", name: "plan.txt", kind: "file", size: 1, mediaType: null };

function sourceOf(
  request?: Request,
  change: (asked: ReturnType<typeof friendsAsked>) => void = () => {},
) {
  const asked = friendsAsked(request);
  change(asked);
  const { getConnection, subscribeConnection, disconnect, reconnect } = createAgentSource({
    sessions: [],
    features: [answerAttachmentsFeature],
  });
  const agents = [...new Set(asked.sample.sessions.map(({ agent }) => agent))];
  const source = createMockSource(asked.sample, {
    missions: [asked.mission],
    agent: { reply: () => [], followUp: () => [] },
    agents: agents.map((agent) => agentWith(agent, allCapabilities)),
  });
  return { ...source, getConnection, subscribeConnection, disconnect, reconnect };
}

const card = () => within(requestCard("colours")!);
const inThread = () =>
  within(document.querySelector<HTMLElement>('[data-conversation="colours"]')!);
const box = () =>
  inThread().getByRole<HTMLTextAreaElement>("textbox", { name: /^(Reply in the thread|Message)$/ });
const chatState = () => queryChatCard(chatCard)?.dataset.cardState;
const answerButton = () => inThread().findByRole("button", { name: "Answer" });

async function open(
  source = sourceOf(),
  { at = beside, settled = true }: { at?: typeof beside | typeof page; settled?: boolean } = {},
) {
  const app = renderApp({ source });
  const answer = vi.spyOn(source, "answer");
  const send = vi.spyOn(source, "send");
  act(() => showView(at));
  await waitFor(() => expect(requestCard("colours")).toBeTruthy());
  await waitFor(() => expect(card().queryByText("Loading the request…")).toBeNull());
  if (settled) letCardsSettle();
  return { ...app, source, answer, send };
}

/** Writes in the box of the thread, and presses the keys once what they send is the answer. */
async function write(user: Awaited<ReturnType<typeof open>>["user"], words: string, keys?: string) {
  const field = box();
  await user.click(field);
  await user.keyboard(words);
  await answerButton();
  if (keys) await user.keyboard(keys);
  return field;
}

const answersOf = (answer: Awaited<ReturnType<typeof open>>["answer"]) =>
  answer.mock.calls.map(([session, request, given]) => ({ session, request, given }));

const given = (one: object) => [
  { session: "colours", request: "colour", given: { kind: "question", answers: [one] } },
];

describe("words in the message box of a thread", () => {
  test("answer its question beside the chat, and both cards close", async () => {
    const { user, answer, send } = await open();
    const field = await write(user, "  Purple ");
    expect(chatState()).toBe("open");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(requestCard("colours")).toBeNull());
    expect(answersOf(answer)).toEqual(given({ chosen: [], written: "Purple" }));
    expect(send).not.toHaveBeenCalled();
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
    await waitFor(() => expect(chatState()).toBe("answered"));
    expect(screen.queryByText(/waiting for the/)).toBeNull();
  });

  test("answer it on the page of the thread, with the round button", async () => {
    const { user, answer, send } = await open(sourceOf(), { at: page });
    const field = await write(user, "Purple");
    await user.click(await answerButton());
    await waitFor(() => expect(requestCard("colours")).toBeNull());
    expect(answersOf(answer)).toEqual(given({ chosen: [], written: "Purple" }));
    expect(send).not.toHaveBeenCalled();
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
  });

  test("go with the ticks of a question that takes several answers", async () => {
    const { user, answer } = await open(sourceOf(several));
    await user.click(card().getByRole("checkbox", { name: /Green/ }));
    await write(user, "Purple", "{Enter}");
    await waitFor(() => expect(answer).toHaveBeenCalled());
    expect(answersOf(answer)).toEqual(given({ chosen: ["Green"], written: "Purple" }));
  });

  test("go with the files and the quotes of the box, and files alone are an answer", async () => {
    const { user, answer, source } = await open();
    const draft = sessionDraft(source, "colours");
    const chips = [{ state: "ready" as const, file: plan, since: Date.now() }];
    act(() =>
      draft.update({
        chips,
        excerpts: [{ kind: "quote", source: "the agent", text: "Blue is usual." }],
      }),
    );
    await write(user, "Not that");
    answer.mockResolvedValueOnce(failed("The disk is full."));
    await user.keyboard("{Enter}");
    await inThread().findByText("The disk is full.");
    expect(draft.read()).toMatchObject({ text: "Not that", chips, excerpts: [{ kind: "quote" }] });
    act(() => draft.update({ text: "", excerpts: [] }));
    await user.click(await answerButton());
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    expect(answersOf(answer)).toEqual([
      ...given({ chosen: [], written: "> Blue is usual.\n\nNot that", attachments: [plan] }),
      ...given({ chosen: [], written: null, attachments: [plan] }),
    ]);
    await waitFor(() => expect(draft.read()).toMatchObject({ text: "", chips: [], excerpts: [] }));
  });

  test("wait in the locked box while the answer is on its way, and nothing sends a second one", async () => {
    const { user, answer, source, send } = await open();
    const reply = deferred<Outcome<void>>();
    const real = source.answer;
    answer.mockImplementationOnce(async (...args) => {
      await reply.promise;
      return real(...args);
    });
    const field = await write(user, "Purple", "{Enter}");
    expect(field.value).toBe("Purple");
    expect(field.readOnly).toBe(true);
    await user.keyboard("{Enter}{Alt>}{Enter}{/Alt}");
    fireEvent.click(within(queryChatCard(chatCard)!).getByRole("button", { name: "Green" }));
    fireEvent.click(card().getByRole("button", { name: "Green" }));
    expect(answer).toHaveBeenCalledTimes(1);
    answer.mockRestore();
    await act(async () => reply.resolve({ ok: true, value: undefined }));
    await waitFor(() => expect(field.value).toBe(""));
    expect(field.readOnly).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test("leave what stood in the card's own field in the box", async () => {
    const { user } = await open(sourceOf(ownWordsOnly));
    fireEvent.change(card().getByRole("textbox", { name: "Your answer" }), {
      target: { value: "Half a thought" },
    });
    await write(user, "Purple", "{Enter}");
    await waitFor(() => expect(box().value).toBe("Half a thought"));
  });

  test("answer and go to the next one", async () => {
    const { user, answer, send } = await open(sourceOf(), { at: page });
    await write(user, "Purple");
    await user.click(inThread().getByRole("button", { name: "Send options" }));
    const names = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(names).toEqual([
      expect.stringMatching(/^Answer/),
      expect.stringMatching(/^Send now.*Alt\+Enter$/),
      expect.stringMatching(/^Send when done/),
      expect.stringMatching(/^Send and go to next/),
    ]);
    await user.click(screen.getByRole("menuitem", { name: /^Send and go to next/ }));
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(send).not.toHaveBeenCalled();
  });
});

/** The same question in a session that belongs to no project. */
const alone = () =>
  sourceOf(undefined, ({ sample }) => {
    sample.sessions = sample.sessions.map((row) => {
      if (row.id !== "colours") return row;
      const { mission: _, ...fields } = row;
      return fields as Session;
    });
  });

describe("a message as before", () => {
  test("with Alt and Enter", async () => {
    const { user, answer, send } = await open();
    await write(user, "How long?", "{Alt>}{Enter}{/Alt}");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]).toEqual(["colours", "How long?", "steer"]);
    expect(answer).not.toHaveBeenCalled();
  });

  const twoRequests = () =>
    sourceOf(undefined, ({ sample }) => {
      sample.timelines.colours!.push(openItem(approvalRequest("second")));
    });
  test.each([
    ["a card with two questions", () => sourceOf(questionRequest()), beside],
    ["a question without own words", () => sourceOf(choicesOnly), beside],
    ["a permission", () => sourceOf(approvalRequest()), beside],
    ["a second open request", twoRequests, beside],
    ["a session without a project", alone, page],
  ])("with %s", async (_, make, at) => {
    useFastClock();
    const { user, answer, send } = await open(make(), { at });
    await act(() => vi.advanceTimersByTimeAsync(settleTime));
    await user.click(box());
    await user.keyboard("Purple");
    expect(inThread().queryByRole("button", { name: "Answer" })).toBeNull();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(answer).not.toHaveBeenCalled();
  });

  test("within the first moment of the question", async () => {
    useFastClock();
    const { answer, send } = await open(sourceOf(), { settled: false });
    const field = box();
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "By the way" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(answer).not.toHaveBeenCalled();
  });
});

describe("an answer that was not taken leaves the words in the box", () => {
  test("when the question was answered elsewhere", async () => {
    const { user, answer, send } = await open();
    answer.mockResolvedValue({
      ok: false,
      failure: { code: errorCode.requestClosed, message: "The question was answered already." },
    });
    const field = await write(user, "Purple", "{Enter}");
    await inThread().findByText("The question was answered already.");
    expect(field.value).toBe("Purple");
    expect(field.readOnly).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test("when the server refuses, and it can be sent again", async () => {
    const { user, answer, send } = await open();
    answer.mockResolvedValueOnce(failed("Choose two answers."));
    const field = await write(user, "Purple", "{Enter}");
    await inThread().findByText("Choose two answers.");
    expect(field.value).toBe("Purple");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(field.value).toBe(""));
    expect(answer).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
  });

  test("when it is too long", async () => {
    const { user, answer, send } = await open();
    const field = await write(user, "x");
    fireEvent.change(field, { target: { value: "x".repeat(maxWrittenLength + 1) } });
    await user.keyboard("{Enter}");
    await inThread().findByText("This message is too long. Shorten it to 10,000 characters.");
    expect(answer).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(field.value).toHaveLength(maxWrittenLength + 1);
  });
});

describe("the card in a thread", () => {
  const choice = (name: string) => card().getByRole("button", { name });
  const dismiss = () => card().getByRole("button", { name: "Dismiss" });
  const field = () => card().queryByRole("textbox", { name: "Your answer" });
  const green = given({ chosen: ["Green"], written: null });

  test("answers with one press on a choice, once, and the focus goes to the box", async () => {
    const { user, answer } = await open();
    expect(card().queryByRole("button", { name: /Send/ })).toBeNull();
    await user.dblClick(choice("Green"));
    await waitFor(() => expect(requestCard("colours")).toBeNull());
    expect(answersOf(answer)).toEqual(green);
    await waitFor(() => expect(document.activeElement).toBe(box()));
    await waitFor(() => expect(chatState()).toBe("answered"));
  });

  test("marks a choice with the keys, and Enter answers with it", async () => {
    const { user, answer } = await open(sourceOf(), { at: page });
    act(() => requestCard("colours")!.focus());
    for (const [key, name] of [
      ["2", "Green"],
      ["{ArrowDown}", "Orange"],
      ["{Home}", "Blue"],
      ["{End}", "Orange"],
      ["{ArrowUp}", "Green"],
    ] as const) {
      await user.keyboard(key);
      expect(document.activeElement).toBe(choice(name));
    }
    expect(answer).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(answersOf(answer)).toEqual(green));
  });

  test("does nothing with a key while it is folded", async () => {
    const { user, answer } = await open();
    const title = card().getByRole("button", { name: /has a question$/ });
    await user.click(title);
    await user.keyboard("2");
    expect(document.activeElement).toBe(title);
    expect(answer).not.toHaveBeenCalled();
  });

  test("takes no press and no Enter in the first moment, also after it was unfolded", async () => {
    useFastClock();
    const { answer } = await open(sourceOf(), { settled: false });
    const title = card().getByRole("button", { name: /has a question$/ });
    fireEvent.click(choice("Green"));
    await act(() => vi.advanceTimersByTimeAsync(settleTime));
    fireEvent.click(title);
    fireEvent.click(title);
    fireEvent.click(choice("Green"));
    expect(answer).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(settleTime));
    fireEvent.click(choice("Green"));
    expect(answer).toHaveBeenCalledTimes(1);
  });

  test("has Dismiss with and without the field, and sends what is written there", async () => {
    const { user, answer } = await open();
    expect(field()).toBeNull();
    expect(dismiss()).toBeTruthy();
    await user.click(choice("Write another answer"));
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await user.keyboard("2");
    expect(field()).toHaveProperty("value", "2");
    expect(choice("Send")).toBeTruthy();
    await user.click(dismiss());
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(answer.mock.calls[0]![2]).toEqual({ kind: "question", answers: null });
  });

  test("has the field at once when the question has no choices", async () => {
    const { user, answer } = await open(sourceOf(ownWordsOnly));
    await user.type(field()!, "Purple");
    await user.click(choice("Send"));
    await waitFor(() =>
      expect(answersOf(answer)).toEqual(given({ chosen: [], written: "Purple" })),
    );
  });

  test("works like that in a subagent of a thread", async () => {
    const child = sourceOf(undefined, ({ sample }) => {
      const asking = sample.sessions.find(({ id }) => id === "colours")!;
      const { mission: _, ...fields } = asking;
      sample.sessions = [
        ...sample.sessions.filter((row) => row !== asking),
        { ...fields, parent: "laptop" } as Session,
      ];
    });
    const { user, answer } = await open(child, { at: page });
    await user.click(choice("Green"));
    await waitFor(() => expect(answersOf(answer)).toEqual(green));
  });

  test("needs Send answer in a session that belongs to no project", async () => {
    const { user, answer } = await open(alone(), { at: page });
    await user.click(card().getByRole("radio", { name: /Green/ }));
    expect(answer).not.toHaveBeenCalled();
    await user.click(choice("Send answer"));
    await waitFor(() => expect(answersOf(answer)).toEqual(green));
  });
});
