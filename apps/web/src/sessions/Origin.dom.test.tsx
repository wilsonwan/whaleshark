import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { currentView, getHistory, goBack } from "../history/history";
import { requestClosedText } from "../requests/model";
import { deferred, failure, openSession, queueEntry, startApp } from "../test/agents";
import { renderApp } from "../test/app";
import { updateLayout, withTools } from "../layout/layout";
import { openSession as openGitSession, startGit } from "../test/git";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import { archivedEntity, flush, liveSource, result, sessionEntity } from "../test/server";
import { needing, openItem, project, session, T0 } from "../test/sessions";
import { createMockSource, type ItemDraft } from "./mock";
import { alreadySentText, type Outcome } from "./project-actions";

const view = () => currentView(getHistory());
const link = (name: string) => screen.getByRole("button", { name: `Open session ${name}` });
const from = { session: "b" };
const message = {
  kind: "user",
  id: "message",
  time: T0,
  text: "Read this **literally** <b>here</b> A\u202eB\u200bC",
  from,
} as const;

test("a row keeps its name, descriptions, search and destination, then Enter opens its archived launcher", async () => {
  const id = "s/" + "🐋".repeat(198);
  const source = createMockSource({
    projects: [project("p1"), project("p2", "Tools")],
    sessions: [
      session("a", {
        startedBy: id,
        worktree: { state: "ready", branch: "work" },
        pullRequest: { number: 9, state: "open", checks: "passed", failed: 0, pending: 0 },
      }),
      session(id, { title: "Planner", project: "p2", unread: true, archivedAt: T0 }),
    ],
  });
  const mark = vi.spyOn(source, "markRead");
  const retain = vi.spyOn(source, "retain");
  const { user } = renderApp({ source });
  const row = screen.getByRole("button", {
    name: "Session a, p1, Sample agent, Idle",
    description: "pull request 9, open, checks passed, Worktree · work, Started by Planner (Tools)",
  });
  expect(mark).not.toHaveBeenCalled();
  expect(retain).toHaveBeenLastCalledWith([]);
  await user.hover(row);
  await waitFor(() =>
    expect(document.querySelector(".floating-layer")?.textContent).toContain(
      "Started by Planner (Tools)",
    ),
  );
  await user.click(row);
  expect(view()).toEqual({ kind: "session", id: "a" });
  const launcher = link("Planner (Tools)");
  expect(launcher.parentElement!.textContent).toContain("Started by Planner (Tools)");
  expect(mark).not.toHaveBeenCalled();
  expect(retain).toHaveBeenLastCalledWith(["a"]);
  launcher.focus();
  await user.keyboard("{Enter}");
  expect(view()).toEqual({ kind: "session", id });
  expect(mark).toHaveBeenCalledExactlyOnceWith(id);
  expect(retain).toHaveBeenLastCalledWith(["a", id]);
  expect(source.getState()!.sessions.find((s) => s.id === id)!.archivedAt).toBe(T0);
  act(goBack);
  expect(view()).toEqual({ kind: "session", id: "a" });
});

test("the row and conversation share a failed lookup, then a fresh view resolves it and follows both names", async () => {
  const { fake, source } = await liveSource({
    entities: [sessionEntity("a", 1, { startedBy: "b" })],
  });
  const { unmount } = renderApp({ source });
  await openSession();
  const reads = () => fake.requests.filter((r) => r.method === "sessions.get");
  expect(reads().map((r) => r.params)).toEqual([{ sessions: ["b"] }]);
  await act(async () => {
    fake.replyTo("sessions.get", { outcome: "failure", reason: "timeout" });
    await flush();
    fake.changed(1, "e1", 1, 2, [sessionEntity("a", 2, { title: "Change", startedBy: "b" })]);
  });
  expect(
    screen.getByRole("button", { name: /^Change,/, description: "Started by another session" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Open session / })).toBeNull();
  expect(document.querySelector('[data-view="session"]')!.textContent).toContain(
    "Started by another session",
  );
  expect(reads()).toHaveLength(0);
  act(goBack);
  await openSession();
  expect(reads()).toHaveLength(1);
  await act(async () => {
    fake.replyTo(
      "sessions.get",
      result({
        epoch: "e1",
        sessions: [
          archivedEntity("b", 2, 1, { title: "", project: "p2", startedBy: "c", unread: true }),
        ],
        missing: [],
      }),
    );
    await flush();
  });
  expect(link("New session (Unknown project)")).toBeTruthy();
  const rename = (seq: number, name: string, title: string) =>
    act(() =>
      fake.changed(1, "e1", seq - 1, seq, [
        { kind: "project", id: "p2", seq, data: { name, path: "/p2" } },
        archivedEntity("b", seq, 1, { title, project: "p2", unread: true }),
      ]),
    );
  rename(3, "a\u202e<em>", "<b>\u200b\n");
  const name = "<b>[U+200B]\\n (a[U+202E]<em>)";
  expect(link(name).querySelector("bdi")!.textContent).toBe(name);
  expect(link(name).querySelector("b,em")).toBeNull();
  expect(
    screen.getByRole("button", { name: /^Change,/, description: `Started by ${name}` }),
  ).toBeTruthy();
  rename(4, "🐳".repeat(101), "x".repeat(199) + "🐋tail");
  expect(link("x".repeat(199) + "… (" + "🐳".repeat(100) + ")")).toBeTruthy();
  rename(5, "Tools", "x".repeat(198) + "🐋");
  expect(link("x".repeat(198) + "🐋 (Tools)")).toBeTruthy();
  expect(reads()).toHaveLength(0);
  expect(fake.waiting()).not.toContain("sessions.markRead");
  expect(fake.waiting()).not.toContain("sessions.archived");
  unmount();
  source.close();
});

test("a new conversation retries a missing launcher shared with the previous one", async () => {
  const { fake, source } = await liveSource({
    entities: [
      sessionEntity("a", 1, { startedBy: "missing" }),
      sessionEntity("b", 1, { startedBy: "missing" }),
    ],
  });
  const { unmount } = renderApp({ source });
  await openSession();
  await act(async () => {
    fake.replyTo("sessions.get", result({ epoch: "e1", sessions: [], missing: ["missing"] }));
    await flush();
  });
  expect(fake.waiting()).not.toContain("sessions.get");
  await openSession("b");
  expect(fake.waiting().filter((m) => m === "sessions.get")).toHaveLength(1);
  unmount();
  source.close();
});

test("a sender is distinct from the launcher, the user and automatic continuation", async () => {
  const attachment = {
    name: "notes.txt",
    kind: "file",
    size: 3,
    mediaType: null,
    id: "notes",
  } as const;
  const { user, source } = startApp({
    sessions: [session("a", { startedBy: "c" }), session("b"), session("c")],
    timelines: {
      a: [
        { ...message, attachments: [attachment] },
        { kind: "user", id: "me", text: "Mine", time: T0 },
        { kind: "user", id: "reset", automatic: "limit-reset", text: "Continue", time: T0 },
        { kind: "unknown", id: "future", time: T0 },
      ],
    },
  });
  await openSession();
  expect(link("Session c")).toBeTruthy();
  const article = await screen.findByRole("article", { name: "Message from Session b" });
  expect(article.textContent).toContain("From Session b");
  expect(article.textContent).toContain(message.text);
  expect(
    Array.from(article.querySelectorAll("[data-hidden-character]"), (mark) =>
      mark.getAttribute("data-hidden-character"),
    ),
  ).toEqual(["U+202E", "U+200B"]);
  expect(article.querySelector("strong, b")).toBeNull();
  expect(article.textContent).toContain("notes.txt");
  const mine = screen.getByRole("article", { name: "You" });
  expect(mine.querySelector("[data-quote-body]")!.textContent).toBe("Mine");
  expect(mine.textContent).not.toContain("From");
  const label = "Sent by Whaleshark after the limit reset";
  const automatic = screen.getByRole("article", { name: label });
  expect(within(automatic).getByText(label)).toBeTruthy();
  expect(automatic.querySelector("[data-quote-body]")!.textContent).toBe("Continue");
  expect(screen.getByText(/This item needs a newer version/)).toBeTruthy();
  act(() => {
    source.write("a", { ...message, id: "taken", from: { session: "absent" } });
  });
  const missing = await screen.findByRole("article", { name: "Message from another session" });
  expect(within(missing).queryByRole("button", { name: /^Open session/ })).toBeNull();
  screen.getByRole("region", { name: "Conversation" }).focus();
  await user.tab();
  expect(document.activeElement).toBe(link("Session b"));
  await user.keyboard("{Enter}");
  expect(view()).toEqual({ kind: "session", id: "b" });
});

test("queue refreshes keep each sender and actions by kind, a lost entry fails, and a manual resend is the person's", async () => {
  const { source, user } = startApp({
    sessions: [session("a", { state: "stopped" }), session("b"), session("c")],
  });
  const held = { ...queueEntry("f"), from };
  const steer = { ...queueEntry("s", "steer"), from: { session: "c" } };
  const future = { ...queueEntry("u", "unknown"), from };
  source.setQueue("a", [held, steer, future]);
  await openSession();
  const rows = () =>
    within(screen.getByRole("list", { name: "Queued messages" })).getAllByRole("listitem");
  const names = () => rows().map((row) => row.getAttribute("aria-label"));
  const action = (i: number, name: string) => within(rows()[i]!).getByRole("button", { name });
  await screen.findByRole("list", { name: "Queued messages" });
  expect(names()).toEqual([
    "Message from Session b",
    "Message from Session c",
    "Message from Session b",
  ]);
  expect(
    screen.getByText("Queued messages wait.", { selector: '[data-view="session"] p' }),
  ).toBeTruthy();
  expect(rows()[1]!.textContent).toContain("Waiting for the agent");
  expect(rows()[2]!.textContent).toContain("Queued:");
  for (const row of rows().slice(1)) expect(within(row).getAllByRole("button")).toHaveLength(1);
  act(() => source.setQueue("a", [steer, held]));
  await waitFor(() =>
    expect(names()).toEqual(["Message from Session c", "Message from Session b"]),
  );
  expect(source.send).not.toHaveBeenCalled();
  expect(action(1, "Edit")).toBeTruthy();
  await user.click(action(0, "Open session Session c"));
  expect(view()).toEqual({ kind: "session", id: "c" });
  expect(source.unqueue).not.toHaveBeenCalled();
  act(goBack);
  await screen.findByRole("list", { name: "Queued messages" });
  source.unqueue.mockResolvedValueOnce(failure(alreadySentText));
  await user.click(action(1, "Send now"));
  expect(await screen.findByText(alreadySentText)).toBeTruthy();
  expect(source.send).not.toHaveBeenCalled();
  await user.click(action(1, "Remove"));
  expect(source.unqueue).toHaveBeenLastCalledWith("a", "f");
  act(() => source.setQueue("a", [{ ...held, id: "next" }]));
  await waitFor(() => expect(rows()).toHaveLength(1));
  await user.click(action(0, "Send now"));
  expect(source.unqueue).toHaveBeenLastCalledWith("a", "next");
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", held.text, "start");
});

const question = questionRequest();
const base = {
  id: question.id,
  request: question.id,
  kind: "request",
  details: question,
  time: T0,
} as const;
const answered = {
  ...base,
  outcome: "answered",
  answers: [{ chosen: ["Loop"], written: "Now" }],
  answeredBy: from,
} as const;

test.each(["answered"] as const)(
  "a question rewritten as %s has independent expansion and navigation",
  async (outcome) => {
    const { source, user } = startApp({
      sessions: [session("a"), session("b")],
      timelines: { a: [openItem(question)] },
    });
    await openSession();
    await screen.findByText("Waiting for you");
    act(() => {
      source.write("a", outcome === "answered" ? answered : { ...base, outcome, answeredBy: from });
    });
    const end = outcome === "answered" ? "Answered" : "Dismissed";
    const toggle = await screen.findByRole("button", { name: `The agent has questions, ${end}` });
    expect(toggle.getAttribute("aria-description")).toBe(`${end} by Session b`);
    expect(toggle.closest("article")!.textContent).toContain(`${end} by Session b`);
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Which part first?")).toBeTruthy();
    if (outcome === "answered") expect(screen.getByText("Loop, Now")).toBeTruthy();
    expect(view()).toEqual({ kind: "session", id: "a" });
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.tab();
    expect(document.activeElement).toBe(link("Session b"));
    await user.keyboard("{Enter}");
    expect(view()).toEqual({ kind: "session", id: "b" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  },
);

test("open, cancelled, human and non-question outcomes have no session link", async () => {
  const records = [
    { ...base, outcome: "answered", answers: [] },
    { ...base, outcome: "dismissed" },
    { ...base, outcome: "cancelled", answeredBy: from },
    { ...base, outcome: "open", answeredBy: from },
    { ...answered, details: approvalRequest(), choice: { label: "Yes", allows: true } },
    { ...answered, details: secretRequest() },
    { ...answered, details: trustRequest(), trusted: true },
  ].map((item, i) => ({ ...item, id: String(i) })) as ItemDraft[];
  const { source } = startApp({
    sessions: [session("a"), session("b")],
    timelines: { a: records },
  });
  const lookup = vi.spyOn(source, "showReference");
  await openSession();
  expect(await screen.findAllByRole("article")).toHaveLength(records.length);
  expect(lookup).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Open session / })).toBeNull();
});

test.each(["agent"])(
  "only the winning item attributes the answer when the %s replies first",
  async (winner) => {
    const { source, user } = startApp({
      sessions: [needing("a", "question", T0, {}, question), session("b")],
      timelines: { a: [openItem(question)] },
    });
    const reply = deferred<Outcome<void>>();
    const answer = vi.spyOn(source, "answer").mockReturnValueOnce(reply.promise);
    await openSession();
    await user.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(answer).toHaveBeenCalledExactlyOnceWith("a", question.id, {
      kind: "question",
      answers: null,
    });
    if (winner === "agent") {
      act(() => {
        source.write("a", answered);
      });
      await act(async () =>
        reply.resolve({
          ok: false,
          failure: { code: "request_closed", message: requestClosedText },
        }),
      );
      expect(await screen.findByText(requestClosedText)).toBeTruthy();
      expect(await screen.findByRole("button", { name: "Open session Session b" })).toBeTruthy();
    } else {
      await act(async () => reply.resolve({ ok: true, value: undefined }));
      expect(screen.queryByRole("button", { name: /Open session / })).toBeNull();
      act(() => {
        source.write("a", { ...base, outcome: "dismissed" });
      });
      await screen.findByRole("button", { name: "The agent has questions, Dismissed" });
      expect(screen.queryByRole("button", { name: /Open session / })).toBeNull();
    }
  },
);

test("the session header shows its pull request and opens the Pull request tab", async () => {
  const { user } = startGit({
    sessions: [
      session("s1", {
        title: "Alpha",
        pullRequest: { number: 12, state: "open", checks: "failed", failed: 2, pending: 0 },
      }),
      session("s2", { title: "Beta" }),
    ],
  });
  act(() => updateLayout((state, window) => withTools(state, false, window)));
  await openGitSession("s1");
  const chip = screen.getByRole("button", {
    name: "Show pull request 12, open, 2 checks failed",
  });
  expect(chip.textContent).toBe("#12");
  await user.click(chip);
  expect(screen.getByRole("tab", { name: "Pull request" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  await openGitSession("s2");
  expect(screen.queryByRole("button", { name: /^Show pull request/ })).toBeNull();
});
