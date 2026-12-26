import { sessionMoveTicketMs } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { questionRequest } from "../test/requests";
import { agentItem, userItem } from "../test/timeline";
import { project, session } from "../test/sessions";
import { createMockSource } from "./mock";
import { mockNetwork } from "./mock-network";
import { sampleLinks } from "./sample-links";
import { ok } from "./project-actions";

function pair() {
  vi.useFakeTimers();
  const network = mockNetwork();
  const laptop = { id: crypto.randomUUID(), name: "Laptop", network };
  const desk = { id: crypto.randomUUID(), name: "Desk", network };
  const queue = [{ id: "later", at: 1, kind: "follow-up" as const, text: "Next step" }];
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [
        session("chat", {
          mode: "auto",
          queue: { count: 1, version: 1 },
          worktree: { branch: "fix", state: "ready" },
        }),
        session("child", { parent: "chat", state: "done" }),
      ],
      queues: { chat: queue },
      links: { chat: sampleLinks(Date.now()) },
      timelines: {
        chat: [userItem(1)],
        child: [
          agentItem(1),
          {
            kind: "request",
            id: "q",
            request: "q",
            time: 2,
            details: questionRequest(),
            outcome: "dismissed",
            answeredBy: { session: "chat" },
          },
        ],
      },
    },
    { computer: laptop },
  );
  const receiver = createMockSource(
    { projects: [project("p2")], sessions: [] },
    { computer: desk },
  );
  onTestFinished(() => {
    source.close?.();
    receiver.close?.();
    vi.useRealTimers();
  });
  async function ticket() {
    const invitation = await receiver.expectMove({
      computer: laptop.id,
      session: "chat",
      project: "p2",
      code: true,
      bytes: 34000000,
      wanted: { agent: "sample-careful", model: null, thinkingLevel: null, mode: "auto" },
    });
    if (!invitation.ok || invitation.value.state !== "ready") throw Error("No invitation");
    return { session: "chat", computer: desk.id, code: true, ticket: invitation.value.ticket };
  }
  return { ticket, source, receiver, queue };
}
test("a ticket is tied to one session and choice, expires and cannot be used again after Stop", async () => {
  const { source, receiver, ticket } = pair();
  const expired = await ticket();
  await vi.advanceTimersByTimeAsync(sessionMoveTicketMs);
  expect((await source.startMove(expired)).ok).toBe(false);
  const fresh = await ticket();
  expect((await source.startMove({ ...fresh, session: "child" })).ok).toBe(false);
  expect((await source.startMove({ ...fresh, code: false })).ok).toBe(false);
  expect((await source.startMove(fresh)).ok).toBe(true);
  expect((await source.send("chat", "No", "start")).ok).toBe(false);
  await source.stopMove("chat");
  expect((await source.startMove(fresh)).ok).toBe(false);
  await vi.advanceTimersByTimeAsync(6000);
  expect(receiver.getState()!.sessions).toEqual([]);
  expect(source.getState()!.sessions[0]?.archivedAt).toBeNull();
});
test("the sample refuses code when a child has its own worktree", async () => {
  const { source, ticket } = pair();
  source.put({
    sessions: [
      session("child", {
        parent: "chat",
        title: "Helper",
        state: "done",
        worktree: { branch: "own", state: "ready" },
      }),
    ],
  });
  expect((await source.startMove(await ticket())).ok).toBe(false);
});

test("sending in the original ends a sample move and leaves an archived child archived", async () => {
  const { source, receiver, ticket } = pair();
  await source.archive("child");
  await source.startMove(await ticket());
  await vi.advanceTimersByTimeAsync(5100);
  expect(receiver.getState()!.sessions[1]?.archivedAt).toEqual(expect.any(Number));
  expect((await source.send("chat", "Here", "start")).ok).toBe(true);
  expect(source.getState()!.sessions[0]?.move).toBeUndefined();
});

test("the sample move keeps the queue, links, branch and finished children together, with no undo across the move", async () => {
  const { source, receiver, ticket, queue } = pair();
  const links = await source.links("links.list", { session: "chat" });
  expect((await source.startMove(await ticket())).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(4100);
  expect(receiver.getState()!.sessions).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  const rows = receiver.getState()!.sessions;
  expect(rows).toHaveLength(2);
  const id = rows[0]!.id;
  expect(rows[0]).toMatchObject({
    project: "p2",
    mode: "accept-edits",
    worktree: { branch: "fix" },
    archivedAt: null,
  });
  expect(rows[1]?.parent).toBe(id);
  expect((await receiver.fetchTimeline(rows[1]!.id)).items[0]?.kind).toBe("agent");
  expect((await receiver.fetchTimeline(rows[1]!.id)).items[1]).toMatchObject({
    answeredBy: { session: id },
  });
  expect(await receiver.links("links.list", { session: id })).toEqual(links);
  expect(await receiver.queue(id)).toEqual(ok(queue));
  expect(await receiver.sessionPoints(id)).toEqual(ok([]));
  expect((await receiver.goBack(id, "i1")).ok).toBe(false);
  expect(source.getState()!.sessions.every((s) => s.archivedAt !== null)).toBe(true);
  await source.unarchive("chat");
  expect(source.getState()!.sessions[0]?.archivedAt).toBeNull();
  expect(source.getState()!.sessions[0]?.move).toBeUndefined();
  expect(await source.sessionPoints("chat")).toEqual(ok([]));
});
