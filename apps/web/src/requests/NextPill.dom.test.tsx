import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { errorCode } from "@whaleshark/protocol";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { deferred, openSession, startApp } from "../test/agents";
import {
  createMockSource,
  currentView,
  getHistory,
  type MockSource,
  renderApp,
  showView,
} from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friendsAsked, missionId } from "../test/missions";
import { requestCard } from "./navigation";
import { approvalRequest } from "../test/requests";
import { needing, openItem, session, T0 } from "../test/sessions";

const pill = () => screen.queryByRole("button", { name: /need.* you · Next$/ });
const allow = () => screen.getByRole("button", { name: "Allow" });
const allowed = () => screen.queryByRole("button", { name: "Allow" });
const box = () => screen.getByRole("textbox", { name: "Message" });

function start(...others: string[]) {
  const requests = new Map(["a", ...others].map((id) => [id, approvalRequest(`${id}-r`)]));
  return startApp({
    sessions: [...requests].map(([id, request], index) =>
      needing(id, "approval", T0 + index, {}, request),
    ),
    timelines: Object.fromEntries([...requests].map(([id, request]) => [id, [openItem(request)]])),
  });
}

test("an answer offers the next session that waits, and nothing opens by itself", async () => {
  const { user } = start("b", "c");
  await openSession("a");
  expect(pill()).toBeNull();
  await user.click(allow());
  await waitFor(() => expect(pill()?.textContent).toBe("2 more need you · Next"));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "a" });
  await user.click(pill()!);
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "b" });
  expect(pill()).toBeNull();
  await waitFor(() => expect(document.activeElement).toHaveProperty("dataset.requestCard"));
  await user.click(allow());
  await waitFor(() => expect(pill()?.textContent).toBe("1 more needs you · Next"));
});

test("it goes away when the person writes, and does not come back", async () => {
  const { user } = start("b");
  await openSession("a");
  await user.click(allow());
  await waitFor(() => expect(pill()).toBeTruthy());
  await user.type(box(), "x");
  expect(pill()).toBeNull();
  await user.clear(box());
  expect(pill()).toBeNull();
});

test("it goes away when nothing waits, and a later request does not bring it back", async () => {
  const { user, source } = start("b");
  await openSession("a");
  await user.click(allow());
  await waitFor(() => expect(pill()).toBeTruthy());
  act(() => source.put({ sessions: [session("b")] }));
  await waitFor(() => expect(pill()).toBeNull());
  act(() => source.put({ sessions: [needing("b")] }));
  expect(screen.getByRole("button", { name: "Next request" })).toBeTruthy();
  expect(pill()).toBeNull();
});

test("an answer that was not taken offers nothing", async () => {
  const { user, source } = start("b");
  vi.spyOn(source, "answer").mockResolvedValue({
    ok: false,
    failure: { code: errorCode.queueFull, message: "The queue is full." },
  });
  await openSession("a");
  await user.click(allow());
  await screen.findByText("The queue is full.");
  expect(pill()).toBeNull();
});

test("it goes away when the person leaves the session", async () => {
  const { user } = start("b", "c");
  await openSession("a");
  await user.click(allow());
  await waitFor(() => expect(pill()).toBeTruthy());
  await openSession("b");
  await openSession("a");
  expect(allowed()).toBeNull();
  expect(pill()).toBeNull();
});

test("an answer that is taken after the person left offers nothing later", async () => {
  const { user, source } = start("b", "c");
  const answer = source.answer.bind(source);
  const reply = deferred<void>();
  vi.spyOn(source, "answer").mockImplementation(async (...args) => {
    await reply.promise;
    return answer(...args);
  });
  await openSession("a");
  await user.click(allow());
  await openSession("b");
  await act(async () => reply.resolve());
  await openSession("a");
  await waitFor(() => expect(allowed()).toBeNull());
  expect(pill()).toBeNull();
});

describe("in the chat of a project", () => {
  beforeEach(useFastClock);
  const project = { kind: "mission", machine: "local", id: missionId } as const;
  const cardOf = (title: string) =>
    screen.findByRole("group", { name: new RegExp(`the thread ${title}$`) });

  /** Tells what is in view in place of the browser. */
  function watchView() {
    const watched = new Map<Element, (isInView: boolean) => void>();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        #tell: (entries: { isIntersecting: boolean }[]) => void;
        constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
          this.#tell = tell;
        }
        observe(element: Element) {
          if (element.matches("[data-chat-card]"))
            watched.set(element, (isIntersecting) => this.#tell([{ isIntersecting }]));
        }
        unobserve() {}
        disconnect() {}
      },
    );
    onTestFinished(() => void vi.unstubAllGlobals());
    return (card: HTMLElement, isInView: boolean) => act(() => watched.get(card)!(isInView));
  }

  async function open(...elsewhere: string[]) {
    const { sample, mission } = friendsAsked();
    const request = approvalRequest("chat-r");
    const sessions = [
      ...sample.sessions.map((row) =>
        row.id === "chat"
          ? needing("chat", "approval", T0, { title: row.title, mission: row.mission! }, request)
          : row,
      ),
      ...elsewhere.map((id) => needing(id)),
    ];
    const timelines = { ...sample.timelines };
    timelines.chat = [...timelines.chat!, openItem(request)];
    const source: MockSource = createMockSource(
      { ...sample, sessions, timelines },
      { missions: [mission], agent: { reply: () => [], followUp: () => [] } },
    );
    const app = renderApp({ source });
    act(() => showView(project));
    await screen.findByText(/^Joining works now/);
    await cardOf("Choose the colours");
    return app;
  }
  const answerTheCoordinator = async () => {
    const own = await waitFor(() => {
      const card = requestCard("chat");
      expect(card).toBeTruthy();
      return card!;
    });
    fireEvent.click(within(own).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(requestCard("chat")).toBeNull());
  };

  test("the cards of threads that can be seen are not offered", async () => {
    await open();
    await answerTheCoordinator();
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(pill()).toBeNull();
  });

  test("a session that waits elsewhere is, and the press leads there", async () => {
    const { user } = await open("elsewhere");
    await answerTheCoordinator();
    await waitFor(() => expect(pill()?.textContent).toBe("1 more needs you · Next"));
    await user.click(pill()!);
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "elsewhere" });
  });

  test("a card counts until it is scrolled into view", async () => {
    const show = watchView();
    const { user } = await open("elsewhere");
    const colours = await cardOf("Choose the colours");
    const windows = await cardOf("Windows installer");
    show(windows, true);
    await answerTheCoordinator();
    await waitFor(() => expect(pill()?.textContent).toBe("2 more need you · Next"));
    show(colours, true);
    expect(pill()?.textContent).toBe("1 more needs you · Next");
    show(colours, false);
    expect(pill()?.textContent).toBe("2 more need you · Next");
    show(windows, false);
    expect(pill()?.textContent).toBe("3 more need you · Next");
    show(windows, true);
    await user.click(pill()!);
    await waitFor(() => expect(document.activeElement).toBe(colours));
  });

  test("a thread that is open beside the chat is not offered", async () => {
    const show = watchView();
    await open();
    show(await cardOf("Windows installer"), true);
    act(() => showView({ ...project, thread: "colours".padEnd(22, "_") }));
    await waitFor(() => expect(requestCard("colours")).toBeTruthy());
    await answerTheCoordinator();
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(pill()).toBeNull();
  });
});
