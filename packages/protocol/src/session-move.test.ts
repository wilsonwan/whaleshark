import { expect, test } from "vite-plus/test";
import {
  entityKinds,
  eventExamples,
  events,
  isMethodName,
  itemContentSchema,
  maxSessionMoveBytes,
  maxSessionMoves,
  methodExamples,
  methods,
  moveDestinationRefusals,
  moveProposalSchema,
  moveSourceRefusals,
  serverFeatures,
  sessionMoveFeature,
  sessionMoveItems,
  sessionMoveMethods,
  sessionMoveSchema,
  sessionMoveTicketMs,
  supportedFeatures,
  timelineItemSchema,
} from "./index.ts";

const inspect = methods["sessions.inspectMove"];
const receive = methods["sessions.expectMove"];
const start = methods["sessions.startMove"];
const request = receive.params.parse(methodExamples["sessions.expectMove"].params[0]);
const move = start.params.parse(methodExamples["sessions.startMove"].params[0]);
const destination = { computer: move.computer, name: "Lamp" };

test("the server and the desktop app know how to move a session", () => {
  expect(sessionMoveFeature).toBe("session-move");
  expect(serverFeatures).toContain(sessionMoveFeature);
  expect(supportedFeatures).toContain(sessionMoveFeature);
  for (const name of Object.keys(sessionMoveMethods)) expect(isMethodName(name)).toBe(true);
  expect(isMethodName("sessions.moveToWorktree")).toBe(true);
  expect([maxSessionMoveBytes, maxSessionMoves, sessionMoveTicketMs]).toEqual([
    1_000_000_000, 2, 600_000,
  ]);
});

test("each refusal has a reason for that computer and a sentence", () => {
  for (const [name, reasons] of [
    ["sessions.inspectMove", moveSourceRefusals],
    ["sessions.expectMove", moveDestinationRefusals],
  ] as const) {
    const schema = methods[name].result;
    const refusals = methodExamples[name].result
      .map((row) => schema.parse(row))
      .filter((row) => row.state === "refused");
    expect(refusals.map((row) => row.reason)).toEqual(reasons);
    for (const row of refusals) {
      expect(schema.safeParse({ ...row, message: "" }).success).toBe(false);
      expect(
        schema.safeParse({ ...row, reason: name === "sessions.inspectMove" ? "agent" : "guest" })
          .success,
      ).toBe(false);
    }
  }
});

test("inspection can report more than the limit and never lists ignored paths", () => {
  const preview = inspect.result.parse(methodExamples["sessions.inspectMove"].result[0]);
  if (preview.state !== "ready" || !preview.repository) throw new Error("expected a repository");
  for (const problem of ["A merge is in progress.", "This repository has submodules."]) {
    const blocked = { ...preview, repository: { ...preview.repository, problem } };
    expect(inspect.result.parse(blocked)).toEqual(blocked);
    for (const bad of ["", "x".repeat(1001), null])
      expect(
        inspect.result.safeParse({
          ...blocked,
          repository: { ...blocked.repository, problem: bad },
        }).success,
      ).toBe(false);
  }
  const repository = { ...preview.repository, bytes: maxSessionMoveBytes + 1, ignored: null };
  expect(
    inspect.result.parse({ ...preview, repository: { ...repository, paths: ["private"] } }),
  ).toEqual({ ...preview, repository });
  for (const bad of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    for (const key of Object.keys(repository))
      expect(
        inspect.result.safeParse({ ...preview, repository: { ...repository, [key]: bad } }).success,
      ).toBe(false);
    for (const key of Object.keys(preview.stays))
      expect(
        inspect.result.safeParse({ ...preview, stays: { ...preview.stays, [key]: bad } }).success,
      ).toBe(false);
  }
});

test("asking for a ticket bounds the selected size and both model choices", () => {
  expect(receive.params.parse({ ...request, bytes: maxSessionMoveBytes }).bytes).toBe(
    maxSessionMoveBytes,
  );
  const offer = receive.result.parse(methodExamples["sessions.expectMove"].result[0]);
  if (offer.state !== "ready") throw new Error("expected a ticket");
  expect(offer.chosen.mode).toBe("ask");
  const wanted = { ...request.wanted, fast: true, ultracode: true };
  expect(receive.params.parse({ ...request, wanted }).wanted).toEqual(wanted);
  expect(receive.result.parse({ ...offer, chosen: wanted })).toMatchObject({ chosen: wanted });
  for (const bytes of [-1, 1.5, maxSessionMoveBytes + 1])
    expect(receive.params.safeParse({ ...request, bytes }).success).toBe(false);
  for (const patch of [
    { agent: "A" },
    { mode: "root" },
    { model: null },
    { model: "a b" },
    { thinkingLevel: "" },
  ]) {
    const choice = { ...request.wanted, ...patch };
    expect(receive.params.safeParse({ ...request, wanted: choice }).success).toBe(false);
    expect(receive.result.safeParse({ ...offer, chosen: choice }).success).toBe(false);
  }
  for (const ticket of [undefined, "", move.ticket + "0", move.ticket.toUpperCase()]) {
    expect(receive.result.safeParse({ ...offer, ticket }).success).toBe(false);
    expect(start.params.safeParse({ ...move, ticket }).success).toBe(false);
  }
  expect(receive.result.safeParse({ ...offer, expires: -1 }).success).toBe(false);
  expect(receive.params.safeParse({ ...request, project: "" }).success).toBe(false);
  for (const patch of [{ computer: "lamp" }, { code: undefined }, { code: 1 }]) {
    expect(start.params.safeParse({ ...move, ...patch }).success).toBe(false);
    expect(receive.params.safeParse({ ...request, ...patch }).success).toBe(false);
  }
  for (const spec of Object.values(sessionMoveMethods))
    for (const session of ["", "🐋".repeat(201)])
      expect(spec.params.safeParse({ ...move, ...request, session }).success).toBe(false);
});

test("reconnecting sees progress, uncertainty, failure and the new session independently of the turn", () => {
  const rows = methodExamples["sessions.get"].result.flatMap(
    (row) => methods["sessions.get"].result.parse(row).sessions,
  );
  expect(rows.map((row) => row.data.move?.step).filter(Boolean)).toEqual([
    "packing",
    "sending",
    "unpacking",
    "unknown",
    "failed",
    "done",
  ]);
  const live = eventExamples["directory.changed"].flatMap((change) =>
    events["directory.changed"].data
      .parse(change)
      .entities.flatMap((entity) =>
        entity.kind === "session" && entity.data.move ? [entity.data.move] : [],
      ),
  );
  expect(live).toEqual(rows.map((row) => row.data.move).filter(Boolean));
  const old = entityKinds.session.data.in.omit({ move: true });
  for (const row of rows) expect(old.parse(row.data)).not.toHaveProperty("move");
  const progress = { ...destination, step: "sending", bytes: 1, total: 1 };
  for (const patch of [
    { bytes: 2 },
    { bytes: -1 },
    { total: maxSessionMoveBytes + 1 },
    { total: 1.5 },
    { step: "done" },
    { step: "other" },
    { name: "\n" },
    { computer: "" },
  ])
    expect(sessionMoveSchema.safeParse({ ...progress, ...patch }).success).toBe(false);
  for (const reason of [
    ...moveSourceRefusals,
    ...moveDestinationRefusals,
    "ticket",
    "size",
    "stopped",
    "failed",
  ]) {
    const failure = {
      ...destination,
      step: "failed",
      message: "Try again.",
      reason,
      bytes: maxSessionMoveBytes + 1,
    };
    expect(sessionMoveSchema.parse(failure)).toEqual(failure);
    expect(sessionMoveSchema.safeParse({ ...failure, message: undefined }).success).toBe(false);
  }
  expect(
    sessionMoveSchema.safeParse({
      ...destination,
      step: "failed",
      reason: "size",
      message: "Too large.",
    }).success,
  ).toBe(false);
});

test("both move lines keep the other computer and session, with the old unknown fallback", () => {
  for (const item of sessionMoveItems) {
    const { id, seq, rev, time, ...move } = item;
    const unknown = { id, seq, rev, time, kind: "unknown" };
    expect(itemContentSchema.parse(item)).toEqual(move);
    expect(
      timelineItemSchema.parse(JSON.parse(JSON.stringify(timelineItemSchema.parse(item)))),
    ).toEqual(item);
    for (const patch of [
      { name: " " },
      { name: "x".repeat(256) },
      { computer: "?" },
      { direction: "away" },
      { session: "" },
      { code: null },
    ]) {
      expect(timelineItemSchema.parse({ ...item, ...patch })).toEqual(unknown);
    }
  }
});

test("only a manual move asks the source to compare histories", () => {
  expect(start.params.parse({ ...move, compareHistory: true })).toMatchObject({
    compareHistory: true,
  });
  expect(move).not.toHaveProperty("compareHistory");
  expect(serverFeatures).toContain("session-move-history");
  expect(supportedFeatures).toContain("session-move-history");
});

test("proposals require a current id and explicit destination while manual moves keep their wire shape", () => {
  const id = "3b2d4796-6d79-4440-9dd2-1e63f0400528";
  const accept = { session: move.session, id, decision: "accept" };
  const decide = methods["sessions.decideMove"].params;
  expect(decide.safeParse(accept).success).toBe(false);
  expect(decide.parse({ ...accept, computer: move.computer }).id).toBe(id);
  expect(
    moveProposalSchema.parse({ id, reason: "Continue there", state: "offered" }).computer,
  ).toBeUndefined();
  expect(start.params.parse({ ...move, proposal: id }).proposal).toBe(id);
  expect(receive.params.parse({ ...request, resume: true }).resume).toBe(true);
  expect(request.resume).toBeUndefined();
  expect(move.proposal).toBeUndefined();
  for (const features of [serverFeatures, supportedFeatures])
    expect(features).toContain("session-move-proposals");
});
