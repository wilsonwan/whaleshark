import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import {
  entityIdSchema,
  errorCode,
  maxSessionMoves,
  moveBytesSchema,
  moveMessageSchema,
  permissionModeSchema,
  sessionMoveMethods,
  sessionMoveTicketMs,
  type ParsedParams,
  type Result,
  type SessionMove,
} from "@whaleshark/protocol";
import { z } from "zod";
import { record, type Span } from "./record/index.ts";
import { cutString } from "./item-size.ts";
import { MoveSizeError } from "./session-move-stream.ts";
import { osReason } from "./exit.ts";
import type { ComputerLinks } from "./computer-links/index.ts";
import { lower } from "./computer-links/visitors.ts";
import type { MoveStream } from "./computer-links/move-stream.ts";
import { requireDurableWrite } from "./full-disk.ts";
import { inTransaction } from "./session-store.ts";
import { MethodError } from "./method-error.ts";
import type { Handlers } from "./methods.ts";
import {
  MoveProblem,
  keepsMoveChoice,
  moveProblems,
  moveFailure,
  moveFeatures,
  packingFailure,
  noHistory,
  type MoveCause,
  type IncomingMove,
  type MoveOffer,
  type MovePacking,
  type MovePackingOptions,
} from "./session-move-pack.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

type Choice = MoveOffer["wanted"];
type Start = ParsedParams<"sessions.startMove">;
type Failure = Extract<SessionMove, { step: "failed" }>;
type Refusal = Extract<Result<"sessions.expectMove">, { state: "refused" }>;
type Target = Pick<Start, "computer" | "session" | "code"> & { name: string };
type Sent = Target & { id: string };
type Claim = ReturnType<Sessions["claimComputerMove"]>;
interface Outgoing extends Target, Claim {
  span: Span;
  stop: AbortController;
  sent?: Sent;
  uncertain?: boolean;
  failure?: Refused;
  checking?: boolean;
  retry?: unknown;
  delay?: number;
}
interface Ticket {
  id: string;
  offer: MoveOffer;
  expires: number;
  chosen: Choice;
  attempt?: string;
  tries: number;
}
interface Options {
  log: (line: string) => void;
  db: DatabaseSync;
  clock: SessionClock;
  packing: MovePacking;
  links: Pick<ComputerLinks, "destination" | "source">;
  sessions: Pick<
    Sessions,
    | "decideMove"
    | "resumeMove"
    | "resumeQueue"
    | "addNotice"
    | "hasMoveProposal"
    | "moveRefusal"
    | "claimComputerMove"
    | "showMove"
    | "archive"
    | "publishMove"
    | "isArchived"
  >;
  project: (id: string) => boolean;
  guest: (id: string) => boolean;
  choose: MovePackingOptions["choose"];
}

const request = z.union([
  sessionMoveMethods["sessions.startMove"].params
    .omit({ computer: true })
    .extend({ left: moveMessageSchema.optional(), attempt: z.uuid(), mode: permissionModeSchema }),
  z.object({ status: z.uuid() }),
]);
const transferDelays = [0, 500, 2000];
const maxTickets = 64;
const waitForProblemReaderMs = 5000;
const keepConfirmedMs = 60 * 24 * 60 * 60 * 1000;
/** A line holds these many SHA-256 commit ids including JSON quotes and separators. */
const maxHave = 3500;
const answer = z.union([
  z.object({
    id: z.uuid(),
    resume: z.literal(true).optional(),
    familyDetails: z.boolean().optional(),
    /** Always true: an older sender refuses a session with short replies without it. */
    quickReplies: z.boolean().optional(),
    have: z.array(z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)).max(maxHave),
  }),
  z.object({ reason: z.enum(["ticket", "agent", "busy", "link", "project", "space"]) }),
]);
const problem = z.object({
  problem: moveMessageSchema,
  kind: z.enum(moveProblems).optional(),
  bytes: z.int().nonnegative().optional(),
});
function sentence(error: MoveProblem) {
  return cutString(error.message, 1000) || problems.failed;
}
async function response<T>(stream: MoveStream, schema: z.ZodType<T>): Promise<T> {
  const value = await stream.read(z.unknown());
  const failure = problem.safeParse(value);
  if (failure.success) {
    if (failure.data.bytes !== undefined) throw new MoveSizeError(failure.data.bytes);
    throw new MoveProblem(failure.data.problem, failure.data.kind ?? "unpack");
  }
  return schema.parse(value);
}
const receipt = z.object({ session: entityIdSchema.nullable() });
const problems = {
  ticket: "The invitation expired or does not match. Ask the other computer again.",
  agent: "The agent is unavailable. Choose a ready agent.",
  project: "The folder is unavailable. Add or restore it first.",
  link: "The computers are no longer linked. Link them again.",
  busy: "Two moves are already in progress. Wait for one to finish.",
  space: "There is too little space. Free some space or leave the code here.",
  failed: "The move did not finish. Try again.",
  stopped: "The move stopped. You can try again.",
  size: "The move exceeds 1 GB. Leave the code here or reduce the size.",
};
class Refused extends Error {
  readonly reason: keyof typeof problems;
  readonly bytes: number | undefined;
  readonly detail: keyof typeof problems | MoveCause;
  constructor(
    reason: keyof typeof problems,
    bytes?: number,
    detail: keyof typeof problems | MoveCause = reason,
  ) {
    super(problems[reason]);
    this.detail = detail;
    this.reason = reason;
    this.bytes = bytes;
  }
}
const refusal = (reason: Refusal["reason"], bytes?: number): Refusal => ({
  state: "refused",
  reason,
  message: problems[reason] + (bytes === undefined ? "" : ` The move needs ${bytes} bytes.`),
});
const recovering = {
  state: "refused",
  reason: "busy",
  message: "This computer is recovering session moves. Try again shortly.",
} as const;
const unavailable = () =>
  new MethodError(
    errorCode.unsupported,
    "This computer cannot move sessions yet. Update Whaleshark.",
  );
const moveSpan = () => record.start("step", { "whaleshark.step": "session_move" }, { root: true });
const destination = ({ computer, name }: Target) => ({ computer, name });

export class ComputerMoves {
  readonly #options: Options;
  readonly #out = new Map<string, Outgoing>();
  readonly #tickets = new Map<string, Ticket>();
  readonly #in = new Map<string, { move: IncomingMove; stop: AbortController }>();
  readonly #streams = new Set<MoveStream>();
  readonly #work = new Set<Promise<void>>();
  #ready = false;
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
    const { db, sessions, packing } = options;
    db.exec(`
      CREATE TABLE IF NOT EXISTS outgoing_moves(
        session TEXT PRIMARY KEY, details TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS incoming_moves(
        id TEXT PRIMARY KEY, computer TEXT NOT NULL, session TEXT, confirmed INTEGER
      ) STRICT
    `);
    db.prepare("DELETE FROM incoming_moves WHERE confirmed < ?").run(
      options.clock.now() - keepConfirmedMs,
    );
    for (const row of db
      .prepare(
        "DELETE FROM outgoing_moves WHERE session NOT IN (SELECT id FROM sessions) RETURNING session",
      )
      .all())
      options.log(`Dropped the move of deleted session ${String(row.session)}`);
    for (const row of db.prepare("SELECT details FROM outgoing_moves").all()) {
      const sent = JSON.parse(String(row.details)) as Sent;
      const claim = sessions.claimComputerMove(sent.session);
      const out = {
        ...sent,
        ...claim,
        span: moveSpan(),
        sent,
        uncertain: true,
        stop: new AbortController(),
      };
      this.#out.set(sent.session, out);
      sessions.showMove(sent.session, { ...destination(sent), step: "unknown" });
    }
    this.#track(
      packing
        .recover()
        .then(() => {
          if (this.#closed) return;
          this.#ready = true;
          for (const out of this.#out.values()) this.#check(out);
        })
        .catch((error: unknown) =>
          options.log("Could not recover session moves: " + osReason(error)),
        ),
    );
  }

  #track(work: Promise<void>) {
    this.#work.add(work);
    void work.catch(() => {}).finally(() => this.#work.delete(work));
  }

  ready = () => this.#ready && !this.#closed;
  async close() {
    this.#closed = true;
    for (const out of this.#out.values()) {
      this.#options.clock.clearTimeout(out.retry);
      out.stop.abort();
    }
    for (const stream of this.#streams) stream.close();
    for (const entry of this.#in.values()) entry.stop.abort();
    await Promise.allSettled(this.#work);
  }

  #active() {
    let count = this.#in.size;
    for (const out of this.#out.values()) if (!out.uncertain) count++;
    return count;
  }

  get busy() {
    return this.#active() > 0;
  }

  #atLimit() {
    return this.#active() >= maxSessionMoves;
  }

  changed = () => {
    const { links } = this.#options;
    for (const out of this.#out.values()) {
      if (!links.destination(out.computer) && !out.sent) out.stop.abort();
    }
    for (const [key, { offer }] of this.#tickets)
      if (!links.source(offer.computer)) this.#tickets.delete(key);
    for (const { move, stop } of this.#in.values()) {
      const source = links.source(move.computer);
      if (!source || (source.most && lower(move.chosen.mode, source.most) !== move.chosen.mode))
        stop.abort();
    }
  };

  removeProject(project: string) {
    let busy = false;
    for (const out of this.#out.values())
      if (out.project === project) {
        if (!out.sent) out.stop.abort();
        busy = true;
      }
    for (const { move, stop } of this.#in.values())
      if (move.project === project) {
        stop.abort();
        busy = true;
      }
    for (const [key, { offer }] of this.#tickets)
      if (offer.project === project) this.#tickets.delete(key);
    if (busy)
      throw new MethodError(
        errorCode.sessionBusy,
        "Wait for the move to end before removing this folder.",
      );
  }

  #refusal(
    session: string,
  ): Extract<Result<"sessions.inspectMove">, { state: "refused" }> | undefined {
    if (!this.ready()) return recovering;
    if (this.#atLimit()) return { state: "refused", reason: "busy", message: problems.busy };
    if (this.#options.guest(session))
      return {
        state: "refused",
        reason: "guest",
        message: "End the guest link that allows messages first.",
      };
    return this.#options.sessions.moveRefusal(session);
  }

  async #expect(offer: MoveOffer): Promise<Result<"sessions.expectMove">> {
    if (!this.ready()) return recovering;
    const { links, project, packing, clock, choose } = this.#options;
    const { computer, bytes, code, wanted } = offer;
    const source = links.source(computer);
    if (!source) return refusal("link");
    if (!project(offer.project)) return refusal("project");
    if (this.#atLimit()) return refusal("busy");
    try {
      if (!(await packing.space(offer.project, code ? 0 : bytes, code)))
        return refusal("space", bytes);
    } catch (error) {
      return {
        state: "refused",
        reason: "project",
        message: sentence(moveFailure(error, "failed")),
      };
    }
    const refreshed = new Set<string>();
    const chosen = await choose(
      {
        ...wanted,
        project: offer.project,
        mode: lower(wanted.mode, source.most ?? wanted.mode),
      },
      refreshed,
    );
    if (!chosen) return refusal("agent");
    const children = [];
    for (const child of offer.children ?? []) {
      const accepted = await choose({ ...child, project: offer.project }, refreshed);
      children.push({
        ...child,
        model: accepted?.model ?? null,
        thinkingLevel: accepted?.thinkingLevel ?? null,
        fast: !!accepted?.fast,
        ultracode: !!accepted?.ultracode,
      });
    }
    const family = offer.children && { children };
    if (!links.source(computer)) return refusal("link");
    if (!project(offer.project)) return refusal("project");
    const now = clock.now();
    if (this.#atLimit()) return refusal("busy");
    let abandoned: string | undefined;
    for (const [key, entry] of this.#tickets) {
      if (entry.attempt) {
        if (!this.#in.has(entry.id)) abandoned ??= key;
      } else if (entry.expires <= now) this.#tickets.delete(key);
    }
    if (this.#tickets.size >= maxTickets) {
      if (!abandoned) return refusal("busy");
      this.#tickets.delete(abandoned);
    }
    const ticket = randomBytes(32).toString("hex");
    const expires = now + sessionMoveTicketMs;
    this.#tickets.set(ticket, {
      offer: { ...offer, ...family },
      chosen,
      expires,
      id: randomUUID(),
      tries: 0,
    });
    return { state: "ready", ticket, expires, chosen, ...family };
  }

  receive = (computer: string, stream: MoveStream) => {
    this.#streams.add(stream);
    const work = this.#receive(computer, stream).finally(() => this.#streams.delete(stream));
    this.#track(work);
    return work;
  };

  async #reply(stream: MoveStream, id: string, session: string | null) {
    const { db, clock } = this.#options;
    await stream.send({ session });
    if (!session) return;
    await stream.read(z.literal("archived"));
    db.prepare("UPDATE incoming_moves SET confirmed=? WHERE id=?").run(clock.now(), id);
  }

  async #receive(computer: string, stream: MoveStream) {
    const { links, clock, db, packing, project, choose, sessions } = this.#options;
    if (!this.ready()) return;
    const asked = await stream.read(request);
    const source = links.source(computer);
    if (!source) return;
    if ("status" in asked) {
      const id = asked.status;
      if (this.#in.has(id)) return;
      requireDurableWrite(db);
      const row = db
        .prepare("SELECT session FROM incoming_moves WHERE id=? AND computer=?")
        .get(id, computer);
      for (const [secret, entry] of this.#tickets) {
        if (entry.id === id && entry.offer.computer === computer) this.#tickets.delete(secret);
      }
      const session = row ? (row.session ?? packing.finished(id)) : undefined;
      return this.#reply(stream, id, session === undefined ? null : entityIdSchema.parse(session));
    }
    const ticket = this.#tickets.get(asked.ticket);
    if (
      !ticket ||
      (!ticket.attempt && ticket.expires <= clock.now()) ||
      ticket.offer.computer !== computer ||
      ticket.offer.session !== asked.session ||
      !!ticket.offer.resume !== !!asked.proposal ||
      ticket.offer.code !== asked.code ||
      (ticket.attempt && ticket.attempt !== asked.attempt)
    )
      return stream.send({ reason: "ticket" });
    const { offer, id } = ticket;
    if (this.#atLimit() || this.#in.has(id)) return stream.send({ reason: "busy" });
    if (!project(offer.project)) return stream.send({ reason: "project" });
    if (!ticket.attempt) {
      for (const [key, other] of this.#tickets) {
        if (
          other !== ticket &&
          !other.attempt &&
          other.offer.computer === computer &&
          other.offer.session === asked.session
        )
          this.#tickets.delete(key);
      }
    }
    ticket.attempt = asked.attempt;
    ticket.tries++;
    const ceiling = lower(asked.mode, source.most ?? asked.mode);
    const { wanted: _wanted, ...route } = offer;
    const move: IncomingMove = {
      ...route,
      id,
      ceiling,
      name: source.name,
      chosen: ticket.chosen,
      refreshed: new Set(),
    };
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, stream.signal]);
    this.#in.set(id, { move, stop });
    const cut = () => stream.close();
    stop.signal.addEventListener("abort", cut, { once: true });
    try {
      const chosen = await choose(
        { ...ticket.chosen, project: move.project, mode: lower(ceiling, ticket.chosen.mode) },
        move.refreshed,
      );
      if (!chosen) return await stream.send({ reason: "agent" });
      if (
        !keepsMoveChoice(ticket.chosen, chosen) ||
        (offer.resume && chosen.mode !== ticket.chosen.mode)
      )
        return await stream.send({ reason: "ticket" });
      move.chosen = chosen;
      const have =
        move.code || asked.compareHistory
          ? await packing.have(move.project).catch((error: unknown) => {
              throw moveFailure(error, "repository", "The repository there could not be read.");
            })
          : [];
      await stream.send(
        answer.parse({
          id,
          resume: offer.resume,
          ...moveFeatures,
          quickReplies: true,
          have: have.slice(0, maxHave),
        }),
      );
      move.bytes = await stream.read(moveBytesSchema);
      if (
        !(await packing.space(move.project, move.bytes, move.code).catch((error: unknown) => {
          throw moveFailure(error, "unpack", "The other computer could not check the folder.");
        }))
      )
        return await stream.send("space");
      await stream.send("send");
      let read = 0;
      async function* body() {
        for await (const bytes of stream.blocks(move.bytes)) {
          read += bytes.length;
          yield bytes;
        }
      }
      await packing.receive(move, body(), signal).catch((error: unknown) => {
        signal.throwIfAborted();
        throw moveFailure(error, "unpack");
      });
      if (read !== move.bytes) return;
      await stream.send("staged");
      await stream.read(z.literal("finish"));
      signal.throwIfAborted();
      const current = links.source(computer);
      if (
        !project(move.project) ||
        !current ||
        (current.most && lower(chosen.mode, current.most) !== chosen.mode)
      )
        return;
      this.#tickets.delete(asked.ticket);
      try {
        inTransaction(db, () => {
          requireDurableWrite(db);
          db.prepare("INSERT INTO incoming_moves(id,computer) VALUES (?,?)").run(id, computer);
        });
      } catch (error) {
        throw moveFailure(error, "unpack", "The other computer could not save the move.");
      }
      let session: string;
      try {
        session = await packing.finish(id);
      } catch (error) {
        const finished = packing.finished(id);
        if (!finished) throw moveFailure(error, "unpack");
        session = finished;
      }
      sessions.publishMove(session);
      db.prepare("UPDATE incoming_moves SET session=? WHERE id=?").run(session, id);
      requireDurableWrite(db);
      if (asked.left) sessions.addNotice(session, asked.left);
      if (offer.resume) void sessions.resumeMove(session);
      await this.#reply(stream, id, session);
    } catch (error) {
      if (!(error instanceof MoveProblem)) throw error;
      this.#tickets.delete(asked.ticket);
      await stream.send(
        error instanceof MoveSizeError
          ? { problem: problems.size, bytes: error.bytes }
          : { problem: sentence(error), kind: error.kind },
      );
      await pause(waitForProblemReaderMs, undefined, { signal: stream.signal }).catch(() => {});
    } finally {
      try {
        await packing.discard(id);
      } finally {
        if (ticket.tries >= transferDelays.length) this.#tickets.delete(asked.ticket);
        this.#in.delete(id);
      }
    }
  }

  #start(params: Start) {
    const { computer, session, code } = params;
    const { sessions, links } = this.#options;
    const reason = this.#refusal(session);
    if (reason) throw new MethodError(errorCode.sessionBusy, reason.message);
    const peer = links.destination(computer);
    if (!peer)
      throw new MethodError(errorCode.notAllowed, problems.link + " The session is still here.");
    if (peer.supported === false)
      throw new MethodError(
        errorCode.unsupported,
        "The session is still here. Update Whaleshark on the other computer.",
      );
    const out: Outgoing = {
      computer,
      session,
      code,
      name: peer.name,
      ...sessions.claimComputerMove(session, params.proposal, computer),
      span: moveSpan(),
      stop: new AbortController(),
    };
    this.#out.set(session, out);
    sessions.showMove(session, { ...destination(out), step: "packing", bytes: 0, total: 0 });
    this.#track(this.#send(out, params, randomUUID()));
    return {};
  }

  async #send(out: Outgoing, params: Start, attempt: string) {
    const { links } = this.#options;
    const { signal } = out.stop;
    let failure = new Refused("failed");
    for (const delay of transferDelays) {
      let connection = true;
      try {
        if (delay) await pause(delay, undefined, { signal });
        signal.throwIfAborted();
        const peer = links.destination(out.computer);
        if (!peer) throw new Refused("link");
        if (peer.supported === false) {
          failure = new Refused("link");
          failure.message = "The other computer cannot move sessions yet. Update Whaleshark there.";
          break;
        }
        if (peer.supported !== true) throw new Error("Waiting for the link.");
        await peer.transfer(signal, async (stream) => {
          try {
            await this.#write(out, params, attempt, stream);
          } catch (error) {
            connection = stream.signal.aborted && !(error instanceof z.ZodError);
            throw error;
          }
        });
        return;
      } catch (error) {
        if (this.#closed) return;
        if (signal.aborted && !out.sent) {
          failure = new Refused("stopped");
          break;
        }
        if (error instanceof MoveProblem) {
          failure =
            error instanceof MoveSizeError
              ? new Refused("size", error.bytes)
              : new Refused(error.kind === "space" ? "space" : "failed", undefined, error.kind);
          if (!(error instanceof MoveSizeError)) failure.message = sentence(error);
          break;
        }
        if (out.sent) {
          this.#uncertain(out);
          return;
        }
        if (error instanceof Refused) {
          failure = error;
          if (error.reason !== "busy") break;
        } else if (connection) {
          failure = new Refused("failed", undefined, "connection");
          failure.message = "The connection was lost. Try again.";
        } else failure = new Refused("failed");
      }
    }
    if (!this.#closed) this.#fail(out, failure);
  }

  async #write(
    out: Outgoing,
    { ticket, compareHistory, proposal }: Start,
    attempt: string,
    stream: MoveStream,
  ) {
    const { db, sessions, packing } = this.#options;
    const { computer, name, session, code, mode } = out;
    await stream.send({
      ticket,
      attempt,
      session,
      code,
      mode,
      compareHistory,
      proposal,
      left: packing.left?.(session),
    });
    const accepted = await response(stream, answer);
    if ("reason" in accepted) throw new Refused(accepted.reason);
    if (!!accepted.resume !== !!proposal) throw new Refused("ticket");
    const { id, have } = accepted;
    const target = { computer, name };
    sessions.showMove(session, { ...target, step: "packing", bytes: 0, total: 0 });
    if (compareHistory && !have.length) throw noHistory();
    const packed = await packing
      .pack(session, code, have, stream.signal, { familyDetails: accepted.familyDetails === true })
      .catch((error: unknown) => {
        stream.signal.throwIfAborted();
        throw packingFailure(error, code);
      });
    const total = packed.bytes;
    let rejected: MoveProblem | undefined;
    try {
      if (!moveBytesSchema.safeParse(total).success) throw new Refused("size", total);
      await stream.send(total);
      if ((await response(stream, z.enum(["send", "space"]))) === "space")
        throw new Refused("space", total);
      const staged = response(stream, z.literal("staged"));
      void staged.catch((error: unknown) => {
        if (error instanceof MoveProblem) rejected = error;
        stream.close();
      });
      let bytes = 0;
      let shown = 0;
      sessions.showMove(session, { ...target, step: "sending", bytes, total });
      for await (const chunk of packed.stream) {
        bytes += chunk.length;
        if (bytes > total) throw new Refused("failed");
        await stream.block(chunk);
        if (bytes - shown >= 1_000_000) {
          sessions.showMove(session, { ...target, step: "sending", bytes, total });
          shown = bytes;
        }
      }
      if (bytes !== total) throw new Refused("failed");
      sessions.showMove(session, { ...target, step: "unpacking", bytes: total, total });
      await staged;
    } catch (error) {
      if (rejected) throw rejected;
      if (stream.signal.aborted || error instanceof Refused) throw error;
      throw moveFailure(error, "send");
    } finally {
      await packed.close().catch((error: unknown) => {
        throw moveFailure(error, "send");
      });
    }

    stream.signal.throwIfAborted();
    const sent = { computer, name, session, id, code };
    try {
      inTransaction(db, () => {
        requireDurableWrite(db);
        db.prepare("INSERT INTO outgoing_moves VALUES (?,?)").run(session, JSON.stringify(sent));
      });
    } catch (error) {
      throw moveFailure(error, "send", "This computer could not save the move.");
    }
    out.sent = sent;
    await stream.send("finish");
    await this.#receipt(out, stream);
  }

  async #receipt(out: Outgoing, stream: MoveStream) {
    const { session } = await response(stream, receipt);
    if (out.stop.signal.aborted || this.#closed) return;
    if (!session) return this.#fail(out, out.failure ?? new Refused("failed"));
    await this.#archive(out, session);
    await stream.send("archived");
  }

  #uncertain(out: Outgoing) {
    if (this.#out.get(out.session) !== out) return;
    out.uncertain = true;
    this.#options.sessions.showMove(out.session, { ...destination(out), step: "unknown" });
    this.#check(out);
  }

  #check(out: Outgoing) {
    const { clock, links } = this.#options;
    const sent = out.sent;
    if (!sent || out.checking || this.#closed) return;
    out.checking = true;
    const check = async () => {
      try {
        const peer = links.destination(out.computer);
        if (peer?.supported) {
          await peer.transfer(out.stop.signal, async (stream) => {
            await stream.send({ status: sent.id });
            await this.#receipt(out, stream);
          });
        }
      } finally {
        out.checking = false;
        if (!this.#closed && this.#out.get(out.session) === out) {
          out.delay = out.delay === undefined ? 5000 : Math.min(5 * 60_000, out.delay * 2);
          out.retry = clock.setTimeout(() => this.#check(out), out.delay);
        }
      }
    };
    this.#track(check());
  }

  #forget(session: string) {
    this.#options.db.prepare("DELETE FROM outgoing_moves WHERE session=?").run(session);
  }

  async #archive(out: Outgoing, session: string) {
    const { sessions } = this.#options;
    const target = destination(out);
    requireDurableWrite(this.#options.db);
    await sessions.archive(
      { session: out.session, archived: true },
      () => {
        requireDurableWrite(this.#options.db);
        this.#forget(out.session);
      },
      { ...target, kind: "session-move", direction: "to", session, code: out.code },
    );
    this.#out.delete(out.session);
    out.span.end();
    out.release();
  }

  #fail(out: Outgoing, error: Refused) {
    const { sessions, clock } = this.#options;
    clock.clearTimeout(out.retry);
    if (out.sent) {
      try {
        inTransaction(this.#options.db, () => {
          requireDurableWrite(this.#options.db);
          this.#forget(out.session);
        });
      } catch (cause) {
        out.failure = error;
        this.#uncertain(out);
        throw cause;
      }
    }
    this.#out.delete(out.session);
    out.stop.abort();
    out.release();
    const failed: Failure = {
      ...destination(out),
      step: "failed",
      reason: error.reason,
      message: error.message,
      ...(error.bytes !== undefined && { bytes: error.bytes }),
    };
    out.span.end({ "error.type": `move_${error.detail}` });
    sessions.showMove(out.session, failed);
    sessions.resumeQueue(out.session);
  }

  handlers: Pick<Handlers, keyof typeof sessionMoveMethods> = {
    "sessions.decideMove": (params) => this.#options.sessions.decideMove(params),
    "sessions.inspectMove": ({ session }) => {
      const refusal = this.#refusal(session);
      if (refusal?.reason === "turn" && this.#options.sessions.hasMoveProposal(session))
        return this.#options.packing.look(session, true);
      return refusal ?? this.#options.packing.look(session);
    },
    "sessions.expectMove": (offer) => this.#expect(offer),
    "sessions.startMove": (params) => this.#start(params),
    "sessions.stopMove": ({ session }) => {
      const out = this.#out.get(session);
      if (!out) return {};
      if (out.sent)
        throw new MethodError(
          errorCode.sessionBusy,
          "The other computer may already have this session. Wait for confirmation.",
        );
      out.stop.abort();
      return {};
    },
    "sessions.reclaimMove": ({ session }) => {
      const out = this.#out.get(session);
      if (!out?.uncertain || this.#options.sessions.isArchived(session))
        throw new MethodError(
          errorCode.notAllowed,
          "This session is not waiting for confirmation.",
        );
      this.#fail(out, new Refused("stopped"));
      return {};
    },
  };
}

function notOffered(): never {
  throw unavailable();
}

export const noMoves: Pick<Handlers, keyof typeof sessionMoveMethods> = {
  "sessions.decideMove": notOffered,
  "sessions.inspectMove": notOffered,
  "sessions.expectMove": notOffered,
  "sessions.startMove": notOffered,
  "sessions.stopMove": notOffered,
  "sessions.reclaimMove": notOffered,
};
