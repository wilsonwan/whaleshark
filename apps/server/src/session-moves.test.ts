import { record } from "./record/index.ts";
import { SessionStore } from "./session-store.ts";
import { deleteSessionRecords } from "./project-records.ts";
import { MoveProblem } from "./session-move-pack.ts";
import { MoveSizeError } from "./session-move-stream.ts";
import { duplexPair } from "node:stream";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  awaySessionId,
  maxSessionMoveBytes,
  sessionMoveTicketMs,
  type PermissionMode,
} from "@whaleshark/protocol";
import { silentMs } from "./computer-links/wire.ts";
import { MoveStream } from "./computer-links/move-stream.ts";
import type { Call } from "./methods.ts";
import type { IncomingMove, MoveOffer, MovePacking } from "./session-move-pack.ts";
import { setupConnection, setupHandlers } from "./test-connection.ts";
import { ComputerMoves } from "./session-moves.ts";
import { projectId, otherProjectId, setup, tick } from "./sessions-test-support.ts";

const call = {} as Call;
const lamp = projectId;
const desk = otherProjectId;
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const steps = ["packing", "sending", "unpacking", "finishing", "finished"] as const;
type Step = (typeof steps)[number];

async function pair(agent = "test") {
  let old = setup({ defaultMode: "accept-edits" });
  let next = setup({ agent });
  const start = () => old.sessions.start({ project: projectId, agent: "test" }).session.id;
  const session = start();
  const state = {
    linked: true,
    supported: true,
    space: true,
    agent: true,
    project: true,
    guest: false,
    online: true,
    olderReceiver: false,
    contacts: 0,
    log: vi.fn(),
    delay: async (_step: string) => {},
    most: "auto" as PermissionMode,
    bytes: 6,
    closed: 0,
    discarded: 0,
    recovered: 0,
    packed: 0,
    incoming: undefined as IncomingMove | undefined,
    at: (_step: Step) => {},
    break: () => {},
  };
  const receipts = new Map<string, string>();
  const packing: MovePacking = {
    recover: async () => {
      state.recovered++;
    },
    look: async () => ({
      contents: {
        items: 1,
        attachments: 0,
        proofs: 0,
        pages: 0,
        queued: 0,
        subagents: 0,
        pulls: 0,
        issues: 0,
      },
      state: "ready",
      bytes: 6,
      repository: null,
      stays: {
        terminals: 0,
        previews: 0,
        background: 0,
        sideChats: 0,
        guestLinks: 0,
        automations: 0,
      },
    }),
    space: async () => state.space,
    have: async () => {
      await state.delay("checking");
      return ["a".repeat(40)];
    },
    pack: async (_session, code, have) => {
      expect(have).toEqual(code ? ["a".repeat(40)] : []);
      state.packed++;
      state.at("packing");
      await state.delay("packing");
      async function* data() {
        yield Buffer.from("abc");
        state.at("sending");
        await state.delay("sending");
        yield Buffer.from("def");
      }
      return {
        bytes: state.bytes,
        stream: data(),
        close: async () => {
          state.closed++;
        },
      };
    },
    receive: async (move, data) => {
      state.incoming = move;
      await state.delay("slow reader");
      let text = "";
      for await (const chunk of data) text += Buffer.from(chunk).toString();
      expect(text).toBe("abcdef");
      state.at("unpacking");
      await state.delay("unpacking");
    },
    finish: async (id) => {
      state.at("finishing");
      await state.delay("finishing");
      const arrived = next.sessions.start({ project: projectId, agent: "test" }).session.id;
      receipts.set(id, arrived);
      state.at("finished");
      return arrived;
    },
    finished: (id) => receipts.get(id),
    discard: async () => {
      state.discarded++;
    },
  };
  const make = (local: ReturnType<typeof setup>) =>
    new ComputerMoves({
      log: state.log,
      db: local.db,
      clock: local.clock,
      sessions: local.sessions,
      packing,
      project: (id) => id === projectId && state.project,
      guest: () => state.guest,
      choose: async (wanted, refreshed) =>
        state.agent
          ? local.sessions.moveChoice(
              wanted,
              { get: async () => ({ state: "ready", version: null }) },
              refreshed,
            )
          : undefined,
      links: {
        source: (id) =>
          state.linked && id === lamp ? { name: "Lamp", most: state.most } : undefined,
        destination: (id) =>
          state.linked && id === desk
            ? {
                name: "Desk",
                supported: state.supported,
                transfer: async (signal, run) => {
                  state.contacts++;
                  if (!state.online) throw new Error("Away");
                  const [a, b] = duplexPair();
                  const from = new MoveStream(a, a, Buffer.alloc(0), signal);
                  const to = new MoveStream(b, b, Buffer.alloc(0));
                  if (state.olderReceiver) {
                    const send = to.send.bind(to);
                    to.send = (value) => {
                      if (
                        value &&
                        typeof value === "object" &&
                        "familyDetails" in value &&
                        "quickReplies" in value
                      ) {
                        const { familyDetails: _details, quickReplies: _replies, ...old } = value;
                        if ("resume" in old) delete old.resume;
                        return send(old);
                      }
                      return send(value);
                    };
                  }
                  state.break = () => {
                    from.close();
                    to.close();
                  };
                  const taken = receiver
                    .receive(lamp, to)
                    .catch(() => {})
                    .finally(() => to.close());
                  try {
                    await run(from);
                  } finally {
                    from.close();
                    await taken;
                  }
                },
              }
            : undefined,
      },
    });
  let sender = make(old);
  let receiver: ComputerMoves = make(next);
  await tick();
  const offer: MoveOffer = {
    session,
    project: projectId,
    computer: lamp,
    code: true,
    bytes: 6,
    wanted: { agent, mode: "full-access", model: null, thinkingLevel: null },
  };
  const expectMove = (params = offer) => receiver.handlers["sessions.expectMove"](params, call);
  const ask = async (params = offer) => {
    const result = await expectMove(params);
    if (result.state !== "ready") throw new Error(result.reason);
    return { session: params.session, computer: desk, ticket: result.ticket, code: params.code };
  };
  const begin = (
    params: Awaited<ReturnType<typeof ask>> & { compareHistory?: boolean; proposal?: string },
  ) => sender.handlers["sessions.startMove"](params, call);
  const progress = () => old.directory.get("session", session)?.data.move;
  const restart = async (side: "sender" | "receiver") => {
    if (side === "sender") {
      await sender.close();
      await old.sessions.close();
      old = setup({ db: old.db });
      sender = make(old);
    } else {
      await receiver.close();
      await next.sessions.close();
      next = setup({ db: next.db, clock: next.clock });
      receiver = make(next);
    }
    await tick();
  };
  stops.push(async () => {
    await sender.close();
    await receiver.close();
    await old.sessions.close();
    await next.sessions.close();
    old.db.close();
    next.db.close();
  });
  return {
    state,
    session,
    progress,
    start,
    ask,
    begin,
    offer,
    expectMove,
    receipts,
    packing,
    restart,
    get old() {
      return old;
    },
    get next() {
      return next;
    },
    get sender() {
      return sender;
    },
    get receiver() {
      return receiver;
    },
  };
}

test("a move caps permissions, archives once with a link and lets the person unarchive", async () => {
  const p = await pair();
  const params = await p.ask({ ...p.offer, code: false });
  await p.begin(params);
  await expect.poll(() => p.progress()?.step).toBe("done");
  const [arrived] = p.receipts.values();
  expect(p.state.incoming).toMatchObject({
    name: "Lamp",
    code: false,
    bytes: 6,
    ceiling: "accept-edits",
    chosen: { mode: "accept-edits" },
  });
  expect(p.old.sessions.isArchived(p.session)).toBe(true);
  expect(p.old.items(p.session)).toMatchObject([
    { kind: "session-move", direction: "to", computer: desk, session: arrived, code: false },
  ]);
  await p.old.sessions.archive({ session: p.session, archived: false });
  expect(p.progress()).toBeUndefined();
  await p.begin(params);
  await expect.poll(p.progress).toMatchObject({ reason: "ticket" });
  expect(p.receipts.size).toBe(1);
});

test.each([true, false])(
  "packing uses only the features supported by the receiver (older: %s)",
  async (older) => {
    const p = await pair();
    p.state.olderReceiver = older;
    const pack = vi.spyOn(p.packing, "pack");
    await p.begin(await p.ask());
    await expect.poll(p.progress).toMatchObject({ step: "done" });
    expect(pack.mock.calls[0][4]).toEqual({ familyDetails: !older, quickReplies: !older });
  },
);

test.each(steps)("a break at %s completes only once", async (step) => {
  const p = await pair();
  p.state.at = (at) => {
    if (at === step) {
      p.state.at = () => {};
      p.state.break();
    }
  };
  await p.begin(await p.ask());
  await expect
    .poll(
      () => {
        p.old.clock.advance(5000);
        return p.progress()?.step;
      },
      { timeout: 4000 },
    )
    .toBe("done");
  expect(p.receipts.size).toBe(1);
  expect(p.old.sessions.isArchived(p.session)).toBe(true);
  expect(p.old.items(p.session)).toHaveLength(1);
  expect(p.state.closed).toBe(p.state.packed);
});

for (const side of ["sender", "receiver"] as const) {
  test.each(steps)(side + " restarts at %s", async (step) => {
    const p = await pair();
    let restarting: Promise<void> | undefined;
    p.state.at = (at) => {
      if (at !== step) return;
      p.state.at = () => {};
      p.state.online = false;
      p.state.break();
      restarting = p.restart(side);
      if (step === "finishing") throw new Error("Stopped before commit");
    };
    await p.begin(await p.ask());
    await expect.poll(() => !!restarting).toBe(true);
    await restarting;
    p.state.online = true;
    await expect
      .poll(
        () => {
          p.old.clock.advance(5000);
          return p.progress()?.step;
        },
        { timeout: 4000 },
      )
      .toBe(
        step === "finished"
          ? "done"
          : side === "sender" && step !== "finishing"
            ? undefined
            : "failed",
      );
    expect(p.state.recovered).toBe(3);
    expect(p.receipts.size).toBe(step === "finished" ? 1 : 0);
    expect(p.old.sessions.isArchived(p.session)).toBe(step === "finished");
    if (step !== "finished")
      expect(() =>
        p.old.sessions.rename({ session: p.session, title: "Still here" }),
      ).not.toThrow();
    else expect(p.next.sessions.isArchived([...p.receipts.values()][0]!)).toBe(false);
  });
}

test.each(["agent", "space", "project", "link"] as const)(
  "refuses a missing %s",
  async (reason) => {
    const p = await pair();
    p.state[reason === "link" ? "linked" : reason] = false;
    expect(await p.expectMove()).toMatchObject({ state: "refused", reason });
  },
);

test("only the invited session and code choice work within ten minutes", async () => {
  const p = await pair();
  for (const change of [{ session: p.start() }, { code: false }, {}]) {
    const asked = await p.ask({ ...p.offer, ...change });
    if (!Object.keys(change).length) p.next.clock.advance(sessionMoveTicketMs);
    await p.begin({ ...asked, session: p.session, code: true });
    await expect.poll(p.progress).toMatchObject({ reason: "ticket" });
  }
  expect(p.state.packed).toBe(0);
});

test("old computers, guest writers, claims and active turns prevent starting", async () => {
  const p = await pair();
  const params = await p.ask();
  p.state.supported = false;
  expect(() => p.begin(params)).toThrow("Update");
  p.state.supported = true;
  const inspect = (session = p.session) =>
    p.sender.handlers["sessions.inspectMove"]({ session }, call);
  p.state.guest = true;
  expect(await inspect()).toMatchObject({ reason: "guest" });
  p.state.guest = false;
  const release = p.old.sessions.claimMove(p.session);
  expect(await inspect()).toMatchObject({ reason: "changing" });
  release();
  expect(await inspect(await p.old.running())).toMatchObject({ reason: "turn" });
  expect(await inspect()).toMatchObject({ state: "ready" });
});

test("a large pack is closed before sending", async () => {
  const p = await pair();
  p.state.bytes = maxSessionMoveBytes + 1;
  await p.begin(await p.ask());
  await expect
    .poll(p.progress)
    .toMatchObject({ step: "failed", reason: "size", bytes: p.state.bytes });
  expect(p.state.closed).toBe(1);
  expect(p.state.incoming).toBeUndefined();
});

test.each(["stop", "link", "project"] as const)(
  "a %s ends a move and releases the session",
  async (why) => {
    const p = await pair();
    const {
      session,
      old: { sessions },
    } = p;
    const a = await p.ask();
    const b = await p.ask({ ...p.offer, session: p.start() });
    await p.begin(a);
    await p.begin(b);
    expect(p.sender.handlers["sessions.inspectMove"]({ session }, call)).toMatchObject({
      reason: "busy",
    });
    expect(p.progress()?.step).toBe("packing");
    for (const change of [
      () => sessions.send({ session, text: "new" }),
      () => sessions.rename({ session, title: "new" }),
      () => sessions.unqueue({ session, entry: "a" }),
      () => sessions.editQueued({ session, entry: "a", text: "new" }),
      () => sessions.moveQueued({ session, entry: "a", before: null }),
      () => sessions.restoreQueued({ session, entry: "a" }),
      () => sessions.sendQueued({ session, entry: "a" }),
      () => sessions.deleteArchived(session),
      () => sessions.claimMove(session),
    ])
      expect(change).toThrow("in progress");
    if (why === "stop") await p.sender.handlers["sessions.stopMove"]({ session }, call);
    if (why === "link") {
      p.state.linked = false;
      p.sender.changed();
      p.receiver.changed();
    }
    if (why === "project") expect(() => p.sender.removeProject(projectId)).toThrow("Wait");
    await expect.poll(p.progress).toMatchObject({ reason: "stopped" });
    expect(sessions.isArchived(session)).toBe(false);
    expect(() => sessions.rename({ session, title: "new" })).not.toThrow();
  },
);

test("a lost receipt holds the session until reclaimed", async () => {
  const p = await pair();
  p.state.at = (step) => {
    if (step === "finished") {
      p.state.online = false;
      p.state.break();
    }
  };
  await p.begin(await p.ask());
  await expect.poll(p.progress).toMatchObject({ step: "unknown" });
  await expect(p.old.sessions.archive({ session: p.session, archived: true })).rejects.toThrow(
    "in progress",
  );
  await p.sender.handlers["sessions.reclaimMove"]({ session: p.session }, call);
  await p.restart("sender");
  expect(p.progress()).toBeUndefined();
  expect(p.old.sessions.isArchived(p.session)).toBe(false);
});

test("an app connecting during recovery can retry a move without reconnecting", async () => {
  const p = await pair();
  let finishRecovery!: () => void;
  vi.spyOn(p.packing, "recover").mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finishRecovery = resolve;
    }),
  );
  const handlers = setupHandlers({
    movePacking: () => p.packing,
    onStop: (close) => stops.unshift(close),
  });
  const first = setupConnection({ handlers });
  first.hello(["session-move"]);
  first.request(1, "sessions.expectMove", p.offer);
  first.request(2, "sessions.inspectMove", { session: p.session });
  await tick();
  finishRecovery();
  expect(first.sent[0]).toMatchObject({ features: expect.arrayContaining(["session-move"]) });
  for (const reply of first.sent.slice(-2))
    expect(reply).toMatchObject({ result: { state: "refused", reason: "busy" } });
  await tick();
  const older = setupConnection({ handlers });
  expect(older.sent[0]).toMatchObject({ features: expect.arrayContaining(["session-move"]) });
  older.hello();
  older.request(1, "sessions.expectMove", p.offer);
  expect(older.sent.at(-1)).toMatchObject({ error: { code: "unknown_method" } });
  first.request(3, "sessions.expectMove", p.offer);
  await tick();
  expect(first.sent.at(-1)).toMatchObject({ result: { state: "refused", reason: "link" } });
});

test.each(["model", "thinking level"])(
  "a move stops before packing if the confirmed %s disappears",
  async (missing) => {
    const p = await pair("claudecode");
    p.offer.wanted = { ...p.offer.wanted, model: "large", thinkingLevel: "high", ultracode: true };
    const ticket = await p.ask();
    expect(p.next.listings).toHaveLength(1);
    p.next.listing.models =
      missing === "model"
        ? []
        : p.next.listing.models.map((model) => ({
            ...model,
            thinkingLevels: [{ id: "low", name: "Low" }],
          }));
    await p.begin(ticket);
    await expect.poll(p.progress).toMatchObject({ step: "failed", reason: "ticket" });
    expect(p.next.listings).toHaveLength(2);
    expect(p.state.packed).toBe(0);
    expect(p.old.sessions.isArchived(p.session)).toBe(false);
  },
);

test("a model becoming available does not replace the confirmed defaults", async () => {
  const p = await pair();
  p.offer.wanted = { ...p.offer.wanted, model: "large", thinkingLevel: "low" };
  const models = p.next.listing.models;
  p.next.listing.models = [];
  const ticket = await p.ask();
  p.next.listing.models = models;
  await p.begin(ticket);
  await expect.poll(() => p.progress()?.step).toBe("done");
  expect(p.next.listings).toHaveLength(1);
  expect(p.state.incoming?.chosen).toMatchObject({ model: null, thinkingLevel: null });
});

test("the source ceiling and destination limit both apply even if the app asks for more", async () => {
  const p = await pair();
  p.state.most = "ask";
  expect(await p.expectMove()).toMatchObject({ chosen: { mode: "ask" } });
  await p.begin(await p.ask());
  await expect.poll(() => p.progress()?.step).toBe("done");
  expect(p.state.incoming).toMatchObject({ ceiling: "ask", chosen: { mode: "ask" } });
});

test("a move stops if Fast mode disappears after confirmation", async () => {
  const p = await pair("codex");
  const models = p.next.listing.models;
  p.next.listing.models = models.map((m) => ({ ...m, fast: true }));
  const ticket = await p.ask({
    ...p.offer,
    wanted: { ...p.offer.wanted, model: "large", fast: true },
  });
  p.next.listing.models = models;
  await p.begin(ticket);
  await expect.poll(p.progress).toMatchObject({ step: "failed", reason: "ticket" });
  expect(p.state.incoming).toBeUndefined();
});

test("a month offline cannot erase a receipt", async () => {
  const p = await pair();
  p.state.at = (step) => {
    if (step === "finished") {
      p.state.online = false;
      p.state.break();
    }
  };
  await p.begin(await p.ask());
  await expect.poll(p.progress).toMatchObject({ step: "unknown" });
  await p.restart("receiver");
  p.next.clock.jump(32 * 86400000);
  p.old.clock.jump(32 * 86400000);
  p.state.online = true;
  await p.restart("sender");
  await expect.poll(() => p.progress()?.step).toBe("done");
  expect(p.receipts.size).toBe(1);
  expect(p.old.sessions.isArchived(p.session)).toBe(true);
});

test("a coordinator, a child, work from another computer and a running remote child cannot move", async () => {
  const p = await pair();
  const child = p.start();
  const away = p.start();
  p.old.db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(p.session, child);
  p.old.db
    .prepare("UPDATE sessions SET started_away=? WHERE id=?")
    .run(awaySessionId({ role: "from", computer: desk, session: "starter" }), away);
  await p.restart("sender");
  expect(p.old.sessions.moveRefusal(child)?.reason).toBe("subagent");
  expect(p.old.sessions.moveRefusal(away)?.reason).toBe("away");
  const local = setup({
    mission: (id) => (id === coordinator ? { id: desk } : undefined),
    away: { running: () => 1, caller: () => undefined, modeChanged: () => {} },
  });
  let coordinator = "";
  const create = () => local.sessions.start({ project: projectId, agent: "test" }).session.id;
  coordinator = create();
  expect(local.sessions.moveRefusal(coordinator)?.reason).toBe("mission");
  expect(local.sessions.moveRefusal(create())?.reason).toBe("subagent-running");
  await local.sessions.close();
  local.db.close();
});

test("an open question blocks the move even before packing looks", async () => {
  const p = await pair();
  const session = await p.old.running();
  p.old.report({
    type: "request",
    key: "q",
    details: {
      kind: "question",
      questions: [
        { text: "Which folder?", header: null, options: [], multiple: false, written: true },
      ],
    },
  });
  expect(p.old.sessions.moveRefusal(session)?.reason).toBe("question");
});

test("a claim protects settings, answers, undo, schedules and the whole child tree", async () => {
  const p = await pair();
  const { session } = p;
  const child = p.start();
  p.old.db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(session, child);
  await p.restart("sender");
  const { sessions } = p.old;
  const claim = sessions.claimComputerMove(session);
  for (const id of [session, child]) {
    expect(() => sessions.send({ session: id, text: "write" })).toThrow("in progress");
    expect(() =>
      sessions.answer({ session: id, request: "q", answer: { kind: "question", answers: null } }),
    ).toThrow("in progress");
    await expect(sessions.archive({ session: id, archived: true })).rejects.toThrow("in progress");
    await expect(sessions.setMode({ session: id, mode: "ask" })).rejects.toThrow("in progress");
    await expect(
      sessions.setModel({ session: id, model: null, thinkingLevel: null }),
    ).rejects.toThrow("in progress");
    await expect(
      sessions.switchAgent(
        { session: id, agent: "test" },
        { get: async () => ({ state: "ready", version: null }) },
      ),
    ).rejects.toThrow("in progress");
    await expect(sessions.goBack({ session: id, item: "m" })).rejects.toThrow("in progress");
    await expect(sessions.undoGoBack({ session: id })).rejects.toThrow("in progress");
    expect(sessions.moveBlocksDelivery({ kind: "self", session: id })).toBe(true);
  }
  claim.release();
  expect(sessions.moveBlocksDelivery({ kind: "self", session })).toBe(false);
});

test("an interrupted receipt write is recovered from the packing receipt", async () => {
  const p = await pair();
  p.state.at = (step) => {
    if (step === "finished") {
      p.next.db.exec(
        "CREATE TRIGGER lose_reply BEFORE UPDATE ON incoming_moves BEGIN SELECT RAISE(ABORT,'interrupted'); END",
      );
      p.state.online = false;
    }
  };
  await p.begin(await p.ask());
  await expect.poll(p.progress).toMatchObject({ step: "unknown" });
  await p.restart("receiver");
  p.state.online = true;
  await p.restart("sender");
  await expect.poll(() => p.progress()?.step).toBe("done");
  expect(p.old.items(p.session)).toHaveLength(1);
});

test("an interrupted archive is retried with its line in the same transaction", async () => {
  const p = await pair();
  p.old.db.exec(
    "CREATE TRIGGER interrupt_archive BEFORE DELETE ON outgoing_moves BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  p.state.at = (step) => {
    if (step === "finished") p.state.online = false;
  };
  await p.begin(await p.ask());
  await expect.poll(p.progress).toMatchObject({ step: "unknown" });
  expect(p.old.sessions.isArchived(p.session)).toBe(false);
  expect(
    p.old.db.prepare("SELECT count(*) AS n FROM timeline_items WHERE session_id=?").get(p.session)
      ?.n,
  ).toBe(0);
  p.old.db.exec("DROP TRIGGER interrupt_archive");
  p.state.online = true;
  await p.restart("sender");
  await expect.poll(() => p.progress()?.step).toBe("done");
  expect(p.old.items(p.session)).toHaveLength(1);
});

test("the receiver hears that the archive committed and retains that receipt for two months", async () => {
  const p = await pair();
  await p.begin(await p.ask());
  const receipt = () => p.next.db.prepare("SELECT confirmed FROM incoming_moves").get();
  await expect.poll(() => receipt()?.confirmed).toBe(p.next.clock.now());
  expect(p.old.db.prepare("SELECT * FROM outgoing_moves").get()).toBeUndefined();
  await p.restart("sender");
  expect(p.old.items(p.session)).toHaveLength(1);
  p.next.clock.jump(61 * 86400000);
  await p.restart("receiver");
  expect(receipt()).toBeUndefined();
  expect(p.next.sessions.isArchived([...p.receipts.values()][0]!)).toBe(false);
});

test("an older app can offer more code than fits when the packed move fits", async () => {
  const p = await pair();
  vi.spyOn(p.packing, "space").mockImplementation(async (_, bytes) => bytes <= 9);
  const params = await p.ask({ ...p.offer, bytes: 12 });
  await p.begin(params);
  await expect.poll(() => p.progress()?.step).toBe("done");
  expect(p.state.incoming).toMatchObject({ code: true, bytes: 6 });
});

test("free space is checked again for the actual stream before sending", async () => {
  const p = await pair();
  const params = await p.ask();
  p.state.space = false;
  await p.begin(params);
  await expect.poll(p.progress).toMatchObject({ step: "failed", reason: "space", bytes: 6 });
  expect(p.state.incoming).toBeUndefined();
  expect(p.state.closed).toBe(1);
});

test.each([5, 7])("the pack says %i bytes but sends six", async (bytes) => {
  const p = await pair();
  p.state.bytes = bytes;
  await p.begin(await p.ask());
  await expect.poll(p.progress).toMatchObject({ step: "failed", reason: "failed" });
  expect(p.receipts.size).toBe(0);
  expect(p.old.sessions.isArchived(p.session)).toBe(false);
  expect(p.state.closed).toBe(1);
});

test("another computer cannot redeem the ticket", async () => {
  const p = await pair();
  const wrong = await p.expectMove({ ...p.offer, computer: desk });
  expect(wrong).toMatchObject({ reason: "link" });
  const ticket = await p.ask();
  const [a, b] = duplexPair();
  const stream = new MoveStream(b, b, Buffer.alloc(0));
  a.write(JSON.stringify({ ...ticket, attempt: crypto.randomUUID(), mode: "ask" }) + "\n");
  await p.receiver.receive(desk, stream);
  stream.close();
  a.destroy();
  expect(p.state.incoming).toBeUndefined();
  await p.begin(ticket);
  await expect.poll(() => p.progress()?.step).toBe("done");
});

test("an explicit Ultracode model is checked once per move phase without Fast mode", async () => {
  const agent = "claudecode";
  const local = setup({ agent, capabilities: { models: true } });
  const wanted = {
    agent,
    mode: "full-access" as const,
    model: "large",
    thinkingLevel: null,
    ultracode: true,
  };
  const checks = { get: async () => ({ state: "ready" as const, version: null }) };
  const models = local.listing.models;
  expect(await local.sessions.moveChoice(wanted, checks)).toEqual(wanted);
  for (const available of [false, true, false]) {
    local.listing.models = available ? models : models.filter((m) => m.id !== wanted.model);
    const refreshed = new Set<string>();
    const expected = { ...wanted, model: available ? wanted.model : null };
    expect(await local.sessions.moveChoice(wanted, checks, refreshed)).toEqual(expected);
    await local.sessions.moveChoice({ ...wanted, model: "small" }, checks, refreshed);
  }
  expect(local.listings).toHaveLength(4);
  await local.sessions.close();
  local.db.close();
});

test("confirmation refreshes the cached speed listing", async () => {
  const agent = "codex";
  const local = setup({ agent, capabilities: { models: true } });
  const wanted = {
    agent,
    mode: "full-access" as const,
    model: "large",
    thinkingLevel: null,
    fast: true,
  };
  const checks = { get: async () => ({ state: "ready" as const, version: null }) };
  expect(await local.sessions.moveChoice(wanted, checks)).not.toHaveProperty("fast");
  local.listing.models = local.listing.models.map((m) => ({ ...m, fast: true }));
  expect(await local.sessions.moveChoice(wanted, checks)).toEqual(wanted);
  const refreshed = new Set<string>();
  await local.sessions.moveChoice({ ...wanted, model: "missing" }, checks, refreshed);
  await local.sessions.moveChoice(wanted, checks, refreshed);
  await local.sessions.moveChoice(wanted, checks, refreshed);
  expect(local.listings).toHaveLength(3);
  local.listing.models = local.listing.models.map((m) => ({ ...m, fast: false }));
  expect(await local.sessions.moveChoice(wanted, checks)).toEqual({
    ...wanted,
    fast: undefined,
  });
  await local.sessions.close();
  local.db.close();
});

test("a ticket reports a finished child's unavailable speed", async () => {
  const p = await pair("codex");
  const children = [{ ...p.offer.wanted, id: "child", model: "large", fast: true }];
  expect(await p.expectMove({ ...p.offer, children })).toMatchObject({
    children: [{ id: "child", fast: false }],
  });
});

test("an unavailable speed keeps the model, level and Ultracode", async () => {
  const agent = "claudecode";
  const local = setup({ agent, capabilities: { models: true } });
  const wanted = {
    agent,
    mode: "full-access" as const,
    model: "large",
    thinkingLevel: "low",
    ultracode: true,
  };
  const checks = { get: async () => ({ state: "ready" as const, version: null }) };
  expect(await local.sessions.moveChoice({ ...wanted, fast: true }, checks)).toEqual(wanted);
  expect(
    await local.sessions.moveChoice({ ...wanted, fast: true, model: "missing" }, checks),
  ).toEqual({
    ...wanted,
    model: null,
    thinkingLevel: null,
  });
  await local.sessions.close();
  local.db.close();
});

test("the receiver keeps each offered choice without raising the mode", async () => {
  const local = setup({
    offered: [
      { mode: "ask", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ],
    capabilities: { models: true },
  });
  const choose = (model: string, thinkingLevel: string) =>
    local.sessions.moveChoice(
      { agent: "test", mode: "auto", model, thinkingLevel },
      { get: async () => ({ state: "ready", version: null }) },
    );
  expect(await choose("large", "low")).toEqual({
    agent: "test",
    mode: "ask",
    model: "large",
    thinkingLevel: "low",
  });
  expect(await choose("large", "other")).toMatchObject({ model: "large", thinkingLevel: null });
  expect(await choose("missing", "low")).toMatchObject({ model: null, thinkingLevel: null });
  local.modes.narrow("test", "ask", "not available");
  expect(await choose("large", "low")).toBeUndefined();
  await local.sessions.close();
  local.db.close();
});

test.each(["checking", "packing", "sending", "slow reader", "unpacking", "finishing"])(
  "a long pause while %s does not break a live move",
  async (phase) => {
    const p = await pair();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    try {
      let waited = false;
      p.state.delay = async (step) => {
        if (step !== phase) return;
        waited = true;
        for (let i = 0; i < 10; i++) {
          await vi.advanceTimersByTimeAsync(silentMs / 3);
          await tick();
        }
      };
      await p.begin(await p.ask());
      for (let i = 0; i < 100 && p.progress()?.step !== "done"; i++) await tick();
      expect(waited).toBe(true);
      expect(p.progress()?.step).toBe("done");
      expect(p.state.contacts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

async function waiting() {
  const p = await pair();
  p.state.at = (step) => {
    if (step === "finished") {
      p.state.online = false;
      p.state.break();
    }
  };
  await p.begin(await p.ask());
  await expect.poll(p.progress).toMatchObject({ step: "unknown" });
  return p;
}

test("an uncertain move leaves both places free and allows a server restart", async () => {
  const p = await waiting();
  expect(p.sender.busy).toBe(false);
  const a = await p.ask({ ...p.offer, session: p.start() });
  const b = await p.ask({ ...p.offer, session: p.start() });
  await p.begin(a);
  await p.begin(b);
  expect(p.sender.busy).toBe(true);
});

test("a late refusal retries clearing the outgoing move until storage recovers", async () => {
  const p = await pair();
  vi.spyOn(p.packing, "finish").mockRejectedValue(new MoveProblem("Choose another folder."));
  p.old.db.exec(
    "CREATE TRIGGER full BEFORE DELETE ON outgoing_moves BEGIN SELECT RAISE(ABORT,'full'); END",
  );
  await p.begin(await p.ask());
  await expect.poll(p.progress).toMatchObject({ step: "unknown" });
  await expect.poll(() => p.state.contacts).toBe(2);
  await tick();
  p.old.clock.advance(5000);
  await expect.poll(() => p.state.contacts).toBe(3);
  await tick();
  p.old.db.exec("DROP TRIGGER full");
  p.old.clock.advance(10000);
  await expect
    .poll(p.progress)
    .toMatchObject({ step: "failed", message: "Choose another folder." });
  expect(p.old.db.prepare("SELECT * FROM outgoing_moves").get()).toBeUndefined();
  p.old.sessions.send({ session: p.session, text: "continue" });
});

test("unanswered receipt checks back off and keep checking every few minutes", async () => {
  const p = await waiting();
  let calls = p.state.contacts;
  for (const delay of [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]) {
    p.old.clock.advance(delay - 1);
    await tick();
    expect(p.state.contacts).toBe(calls);
    p.old.clock.advance(1);
    await tick();
    expect(p.state.contacts).toBe(++calls);
  }
});

test("a started transfer can retry past the ticket deadline", async () => {
  const p = await pair();
  p.state.at = (step) => {
    if (step === "sending") {
      p.state.at = () => {};
      p.next.clock.advance(sessionMoveTicketMs + 1);
      p.state.break();
    }
  };
  await p.begin(await p.ask());
  await expect.poll(() => p.progress()?.step, { timeout: 3000 }).toBe("done");
  expect(p.state.packed).toBe(2);
});

test.each([true, false])(
  "either phone can confirm first (first phone wins: %s)",
  async (firstWins) => {
    const p = await pair();
    const first = await p.ask();
    const second = await p.ask({ ...p.offer, code: firstWins });
    const unused = firstWins ? second : await p.ask();
    await p.begin(firstWins ? first : second);
    await expect.poll(() => p.progress()?.step).toBe("done");
    expect(p.state.incoming).toMatchObject({ code: firstWins });
    await p.old.sessions.archive({ session: p.session, archived: false });
    await p.begin(unused);
    await expect.poll(p.progress).toMatchObject({ reason: "ticket" });
    expect(p.receipts.size).toBe(1);
  },
);

test("sending in the moved original restores it without redirecting drafts", async () => {
  const p = await pair();
  await p.begin(await p.ask());
  await expect.poll(p.progress).toMatchObject({ step: "done" });
  p.old.sessions.send({ session: p.session, text: "continue here" });
  expect(p.old.sessions.isArchived(p.session)).toBe(false);
  expect(p.progress()).toBeUndefined();
});

test("a moved archive survives a restart until unarchived", async () => {
  const p = await pair();
  await p.begin(await p.ask());
  await expect.poll(() => p.progress()?.step).toBe("done");
  const done = p.progress();
  await p.restart("sender");
  const {
    session,
    old: { sessions },
  } = p;
  const read = () => sessions.read({ sessions: [session] }).sessions[0]?.data.move;
  expect(read()).toEqual(done);
  expect(sessions.archivedPage({}).sessions[0]?.data.move).toEqual(done);
  sessions.fetch({ session });
  expect(read()).toEqual(done);
  await sessions.archive({ session, archived: false });
  expect(read()).toBeUndefined();
  await sessions.archive({ session, archived: true });
  expect(read()).toBeUndefined();
});

test("looking, changing read marks and pinning leave the claim in place", async () => {
  const p = await pair();
  const {
    session,
    old: { sessions },
  } = p;
  await p.begin(await p.ask());
  sessions.fetch({ session });
  sessions.markUnread({ session });
  sessions.markRead({ session });
  sessions.pin({ session, pinned: true });
  sessions.pin({ session, pinned: false });
  expect(() => sessions.send({ session, text: "write" })).toThrow("in progress");
});

test.each(["pack", "space", "have", "receive", "finish"] as const)(
  "a MoveProblem during %s ends the first attempt with just its sentence",
  async (phase) => {
    const p = await pair();
    const params = await p.ask();
    vi.spyOn(p.packing, phase).mockRejectedValue(new MoveProblem("Choose another folder."));
    await p.begin(params);
    await expect
      .poll(p.progress)
      .toMatchObject({ step: "failed", message: "Choose another folder." });
    expect(p.state.contacts).toBe(1);
    expect(p.old.sessions.isArchived(p.session)).toBe(false);
    expect(p.receipts.size).toBe(0);
  },
);

test("only expected problems cross the connection and fit the app message", async () => {
  const p = await pair();
  const problem = new MoveProblem("a".repeat(1200));
  const space = vi.spyOn(p.packing, "space");
  space.mockRejectedValueOnce(problem);
  const message = "a".repeat(999) + "…";
  expect(await p.expectMove()).toMatchObject({ state: "refused", message });
  space.mockRejectedValueOnce(new Error("private"));
  const generic = "The move did not finish. Try again.";
  expect(await p.expectMove()).toMatchObject({ state: "refused", message: generic });
  vi.spyOn(p.packing, "have").mockRejectedValueOnce(problem);
  await p.begin(await p.ask());
  await expect.poll(p.progress).toMatchObject({ step: "failed", message });
  vi.spyOn(p.packing, "pack").mockRejectedValue(new Error("private"));
  await p.begin(await p.ask());
  await expect
    .poll(p.progress, { timeout: 5000 })
    .toMatchObject({ step: "failed", message: "The code could not be packed." });
});

test.each(["pack", "receive"] as const)(
  "a size failure during %s carries bytes separately",
  async (phase) => {
    const p = await pair();
    const bytes = maxSessionMoveBytes + 1;
    vi.spyOn(p.packing, phase).mockRejectedValue(new MoveSizeError(bytes));
    await p.begin(await p.ask());
    await expect.poll(p.progress).toMatchObject({
      step: "failed",
      bytes,
      reason: "size",
      message: "The move exceeds 1 GB. Leave the code here or reduce the size.",
    });
  },
);

test("a recovery failure is logged and leaves moves unavailable", async () => {
  const p = await pair();
  vi.spyOn(p.packing, "recover").mockRejectedValue(new Error("storage unavailable"));
  await p.restart("receiver");
  expect(p.receiver.ready()).toBe(false);
  expect(p.state.log).toHaveBeenCalledWith(expect.stringContaining("storage unavailable"));
});

test.each(["older", "current"])(
  "a deleted session leaves no move at restart (%s server)",
  async (when) => {
    const p = await waiting();
    const { db } = p.old;
    if (when === "older") db.prepare("DELETE FROM sessions WHERE id=?").run(p.session);
    else {
      deleteSessionRecords(db, p.session);
      expect(db.prepare("SELECT * FROM outgoing_moves").get()).toBeUndefined();
    }
    await p.restart("sender");
    expect(db.prepare("SELECT * FROM outgoing_moves").get()).toBeUndefined();
    if (when === "older")
      expect(p.state.log).toHaveBeenCalledWith(
        expect.stringContaining("deleted session " + p.session),
      );
  },
);

test.each([
  ["packing", "The code could not be packed.", "move_pack"],
  ["sending", "The session could not be sent.", "move_send"],
  ["unpacking", "The session could not be unpacked there.", "move_unpack"],
  ["finishing", "The session could not be unpacked there.", "move_unpack"],
  ["default branch", "The default branch is unknown.", "move_default_branch"],
  ["space", "There is too little space.", "move_space"],
  ["connection", "The connection was lost.", "move_connection"],
])("reports and counts a %s failure without personal details", async (phase, message, reason) => {
  const p = await pair();
  const finish = vi.fn();
  const start = vi.spyOn(record, "start").mockImplementation((name, attrs) => {
    if (name === "step" && attrs?.["whaleshark.step"] === "session_move")
      return { end: finish, set: vi.fn(), link: undefined };
    return { end: vi.fn(), set: vi.fn(), link: undefined };
  });
  try {
    p.state.at = (step) => {
      if (phase === "default branch" && step === "unpacking")
        throw new MoveProblem("The default branch is unknown.", "default_branch");
      if (phase === "space" && step === "unpacking")
        throw Object.assign(new Error("private"), { code: "ENOSPC" });
      if (step === phase) throw new Error("private");
      if (phase === "connection" && step === "sending") p.state.break();
    };
    await p.begin(await p.ask({ ...p.offer, code: phase !== "default branch" }));
    await expect.poll(() => p.progress()?.step, { timeout: 4000 }).toBe("failed");
    expect(p.progress()).toMatchObject({ message: expect.stringContaining(message) });
    expect(finish.mock.calls).toEqual([[{ "error.type": reason }]]);
  } finally {
    start.mockRestore();
  }
});

test("waiting messages stay through failure and leave only with the archive", async () => {
  const p = await pair();
  const session = p.session;
  new SessionStore(p.old.db).restoreEntry(
    session,
    { id: "waiting", text: "later", kind: "held", at: 1, revision: 1 },
    ["waiting"],
  );
  await p.restart("sender");
  const queue = () => p.old.sessions.queue({ session }).entries;
  const params = await p.ask();
  p.state.space = false;
  await p.begin(params);
  await expect.poll(p.progress).toMatchObject({ step: "failed", reason: "space" });
  expect(queue()).toHaveLength(1);
  p.state.space = true;
  await p.begin(await p.ask());
  await expect.poll(() => p.progress()?.step).toBe("done");
  expect(queue()).toEqual([]);
  await p.restart("sender");
  expect(queue()).toEqual([]);
});

test.each([true, false])(
  "a manual choice requires history even with code set to %s",
  async (code) => {
    const p = await pair();
    vi.spyOn(p.packing, "have").mockResolvedValue([]);
    await p.begin({ ...(await p.ask({ ...p.offer, code })), compareHistory: true });
    await expect
      .poll(p.progress)
      .toMatchObject({ step: "failed", message: expect.stringContaining("no commit in common") });
    expect(p.state.packed).toBe(0);
  },
);

test("a local receipt journal error is not called a lost connection", async () => {
  const p = await pair();
  p.old.db.exec(
    "CREATE TRIGGER cannot_save BEFORE INSERT ON outgoing_moves BEGIN SELECT RAISE(ABORT,'private'); END",
  );
  await p.begin(await p.ask());
  await expect.poll(() => p.progress()?.step, { timeout: 4000 }).toBe("failed");
  expect(p.progress()).toMatchObject({ message: "This computer could not save the move." });
});

test("a server without moves does not announce manual history checks", () => {
  const client = setupConnection();
  expect(client.sent[0]).toMatchObject({
    features: expect.not.arrayContaining(["session-move-history"]),
  });
});

test("the receiver reports a failure to save the incoming move before publishing it", async () => {
  const p = await pair();
  p.next.db.exec(
    "CREATE TRIGGER cannot_save BEFORE INSERT ON incoming_moves BEGIN SELECT RAISE(ABORT,'private'); END",
  );
  await p.begin(await p.ask());
  await expect
    .poll(p.progress, { timeout: 3000 })
    .toMatchObject({ step: "failed", message: "The other computer could not save the move." });
  expect(p.receipts.size).toBe(0);
});

async function proposal({ queued = false, accepted = true } = {}) {
  const p = await pair();
  const { session, old } = p;
  p.offer.wanted.mode = "accept-edits";
  old.sessions.send({ session, text: "Continue on Desk" });
  await tick();
  if (queued) old.sessions.send({ session, text: "Next task", delivery: "queue" });
  old.sessions
    .conversation()
    .proposeMove(session, "More space", desk, new AbortController().signal);
  const id = old.directory.get("session", session)!.data.moveProposal!.id;
  const accept = () =>
    p.sender.handlers["sessions.decideMove"](
      { session, id, decision: "accept", computer: desk },
      call,
    );
  if (accepted) await accept();
  expect(old.directory.get("session", session)?.data.moveProposal?.state).toBe(
    accepted ? "accepted" : "offered",
  );
  expect(old.sessions.moveRefusal(session)?.reason).toBe("turn");
  expect(old.sessions.moveLive(session, true).changing).toBe(false);
  expect(await p.sender.handlers["sessions.inspectMove"]({ session }, call)).toMatchObject({
    state: "ready",
  });
  return { p, accept, id };
}

test("an accepted proposal waits, rejects repeated approval and a new message cancels it", async () => {
  const { p, accept, id } = await proposal();
  const { old, session } = p;
  expect(accept).toThrow();
  old.sessions.send({ session, text: "Stay here", delivery: "queue" });
  expect(old.directory.get("session", session)?.data.moveProposal).toBeUndefined();
  expect(
    old.items(session).some((i) => i.kind === "notice" && i.text.includes("cancelled the move")),
  ).toBe(true);
  expect(() => old.sessions.claimComputerMove(session, id, desk)).toThrow();
  expect(p.state.contacts).toBe(0);
});

test("a lost receipt never repeats a continuation and a used proposal cannot start again", async () => {
  const { p, id } = await proposal();
  p.old.report({ type: "turn-ended", outcome: "done" });
  await tick();
  const params = { ...(await p.ask({ ...p.offer, resume: true })), proposal: id };
  p.state.at = (step) => {
    if (step === "finished") p.state.break();
  };
  await p.begin(params);
  expect(() => p.begin(params)).toThrow();
  await expect.poll(() => p.progress()?.step, { timeout: 3000 }).toBe("done");
  const [arrived] = p.receipts.values();
  expect(p.next.items(arrived!).filter((i) => i.kind === "user")).toHaveLength(1);
});

test("a manual invitation cannot automatically resume an approved move", async () => {
  const { p, id } = await proposal();
  p.old.report({ type: "turn-ended", outcome: "done" });
  await tick();
  await p.begin({ ...(await p.ask()), proposal: id });
  await expect.poll(() => p.progress()?.step).toBe("failed");
  expect(p.receipts.size).toBe(0);
});

test("an interrupted turn withdraws the decision", async () => {
  const { p, id } = await proposal();
  p.old.report({ type: "turn-ended", outcome: "failed", error: "Could not finish" });
  await tick();
  expect(p.old.directory.get("session", p.session)?.data.moveProposal).toBeUndefined();
  expect(() => p.old.sessions.claimComputerMove(p.session, id, desk)).toThrow();
});
test("a receiver that does not confirm continuation never receives the proposed move", async () => {
  const { p, id } = await proposal();
  p.old.report({ type: "turn-ended", outcome: "done" });
  await tick();
  p.state.olderReceiver = true;
  await p.begin({ ...(await p.ask({ ...p.offer, resume: true })), proposal: id });
  await expect.poll(() => p.progress()?.step).toBe("failed");
  expect(p.state.packed).toBe(0);
});

test("an unanswered move offer lets the next queued message start", async () => {
  const { p } = await proposal({ queued: true, accepted: false });
  const { old, session } = p;
  old.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(old.sessions.queue({ session }).entries).toEqual([]);
  expect(old.items(session).filter((item) => item.kind === "user")).toMatchObject([
    { text: "Continue on Desk" },
    { text: "Next task" },
  ]);
});

test.each(["space", "stopped"])("an approved move releases the queue after %s", async (reason) => {
  const { p, id } = await proposal({ queued: true });
  const { old, session } = p;
  old.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(old.sessions.queue({ session }).entries).toHaveLength(1);
  const params = { ...(await p.ask({ ...p.offer, resume: true })), proposal: id };
  if (reason === "space") p.state.space = false;
  await p.begin(params);
  if (reason === "stopped") await p.sender.handlers["sessions.stopMove"]({ session }, call);
  await expect.poll(p.progress).toMatchObject({ step: "failed", reason });
  expect(old.sessions.queue({ session }).entries).toEqual([]);
  expect(old.items(session).filter((item) => item.kind === "user")).toMatchObject([
    { text: "Continue on Desk" },
    { text: "Next task" },
  ]);
});
