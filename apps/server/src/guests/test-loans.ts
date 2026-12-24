import { noWay } from "./way/test-way.ts";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { GuestLoan, Guests as GuestsState, ParsedParams, Result } from "@whaleshark/protocol";
import { Directory } from "../directory.ts";
import type { startSsh } from "../hub/courier.ts";
import { guestsSocketName, memberGreeting } from "../hub/program.ts";
import { StandInSsh } from "../hub/test-reach.ts";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { Hider } from "./hide.ts";
import { Guests } from "./index.ts";
import { loansGreeting } from "./loan-wire.ts";
import type { GuestNotice } from "./own-copy.ts";
import { PlayedSessions } from "./test-played-sessions.ts";
import { playedLauncher, type PlayedProgram } from "./test-launcher.ts";

export const [hubId, lampId, deskId] = ["1", "2", "3"].map(
  (digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`,
) as [string, string, string];
export const session = "00000000-0000-4000-8000-000000000001";
export const other = "00000000-0000-4000-8000-000000000002";

export const settle = (ms = 40) => sleep(ms);

const call = { sendEvent: () => {}, subscribe: () => {} } as unknown as Call;

export async function refused(act: () => unknown): Promise<[string, string]> {
  try {
    await act();
  } catch (error) {
    if (error instanceof MethodError) return [error.code, error.message];
    throw error;
  }
  throw new Error("It was not refused");
}

/** One computer with its guests. Only the way between computers is a stand-in. */
export class Computer {
  readonly id: string;
  readonly db = memoryDatabase();
  readonly played = new PlayedSessions();
  readonly #world: LoanWorld;
  secrets: string[] = [];
  notices: GuestNotice[] = [];
  readonly log: string[] = [];
  launcher = playedLauncher();
  directory!: Directory;
  guests!: Guests;
  /** The hub that this computer chose, unless it is somebody else's. */
  hub: string | null = hubId;

  constructor(world: LoanWorld, id: string) {
    this.#world = world;
    this.id = id;
    this.start();
  }

  start(): void {
    const world = this.#world;
    const chosen = () => this.hub;
    const isHub = () => this.hub === this.id;
    this.launcher = playedLauncher();
    this.directory = new Directory("epoch");
    const sessions = this.played.start(this.directory, () => {});
    this.played.put(session);
    this.played.put(other, { title: "Something else" });
    const home = `/home/${this.id.slice(0, 1)}`;
    this.guests = new Guests({
      db: this.db,
      directory: this.directory,
      sessions,
      around: () => ({ folders: ["/work/kite"], home }),
      hider: new Hider({
        clock: world.clock,
        known: () => this.secrets,
        given: (text) => text,
        isToken: () => false,
      }),
      launcher: this.launcher,
      outside: noWay,
      clock: world.clock,
      home,
      dataDir: world.dataDir,
      log: (line) => this.log.push(line),
      hub: {
        get id() {
          return chosen();
        },
        get isHub() {
          return isHub();
        },
        canBeJoined: true,
        way: () =>
          this.hub === null || isHub()
            ? undefined
            : { user: "sam", folder: "/", addresses: [{ address: "192.0.2.1", port: 22 }] },
        computerOf: (line) => world.computerOf(line),
        isMember: (computer) => world.lines.has(computer),
      },
      startSsh: ((...[, , , , options]: Parameters<typeof startSsh>) =>
        world.ssh(this.id, options?.signal)) as unknown as typeof startSsh,
      notify: (notice) => this.notices.push(notice),
    });
    this.guests.start();
  }

  async restart(): Promise<void> {
    await this.guests.stop();
    this.start();
    await settle();
  }

  async choose(hub: string | null): Promise<void> {
    this.hub = hub;
    this.guests.hubChanged();
    await settle();
  }

  get state(): GuestsState {
    return this.guests.handlers["guests.subscribe"]({}, call) as GuestsState;
  }

  get program(): PlayedProgram {
    return this.launcher.programs.at(-1)!;
  }

  lend(more: Partial<ParsedParams<"guests.lend">> = {}): GuestLoan {
    const params = { session, name: "Kim", scope: "all", lasts: "day", ...more } as const;
    return (this.guests.handlers["guests.lend"](params, call) as Result<"guests.lend">).loan;
  }

  takeBack(loan: string): void {
    void this.guests.handlers["guests.takeBack"]({ loan }, call);
  }

  async make(
    computer: string,
    loan: GuestLoan,
    more: Partial<ParsedParams<"guests.make">> = {},
  ): Promise<Result<"guests.make">> {
    const { scope, lasts, name } = loan;
    return (await this.guests.handlers["guests.make"](
      {
        session: loan.session,
        name,
        scope,
        lasts,
        suggest: false,
        files: false,
        from: { computer, loan: loan.id },
        ...more,
      },
      call,
    )) as Result<"guests.make">;
  }

  /** Makes a link to a session of this computer. */
  async makeOwn(more: Partial<ParsedParams<"guests.make">> = {}): Promise<Result<"guests.make">> {
    const params = { session, name: "Kim", scope: "all", lasts: "day", ...more } as const;
    return (await this.guests.handlers["guests.make"](
      { suggest: false, files: false, ...params },
      call,
    )) as Result<"guests.make">;
  }

  async renew(link: string, loan?: string): Promise<Result<"guests.make">> {
    return (await this.guests.handlers["guests.renew"]({ link, loan }, call)) as Awaited<
      Result<"guests.make">
    >;
  }

  stopLink(link: string): void {
    void this.guests.handlers["guests.stop"]({ link }, call);
  }

  /** What the guests of a link see now, as the program was told. */
  seen(link: string): { title: string; away: boolean; texts: string[] } | undefined {
    let seen: { title: string; away: boolean; items: Map<number, string> } | undefined;
    for (const order of this.program.orders) {
      if (order.kind === "link" && order.link.id === link)
        seen = { title: order.link.title, away: order.link.away, items: new Map() };
      if (!seen || !("link" in order) || order.link !== link) continue;
      const { items } = seen;
      if (order.kind === "title") seen.title = order.title;
      if (order.kind === "away") seen.away = order.away;
      if (order.kind === "copy") items.clear();
      if (order.kind === "stop") seen = undefined;
      if (order.kind !== "items") continue;
      for (const { n, text } of order.items) items.set(n, text);
      for (const n of items.keys()) if (n < order.first) items.delete(n);
    }
    if (!seen) return undefined;
    const { title, away, items } = seen;
    return { title, away, texts: [...items].sort(([a], [b]) => a - b).map(([, text]) => text) };
  }
}

/** A hub and the computers that joined it. */
export class LoanWorld {
  readonly clock = new TestClock();
  readonly dataDir: string;
  /** The line in `authorized_keys` of each computer that the hub knows. */
  readonly lines = new Map<string, string>();
  readonly hub: Computer;
  readonly #all: Computer[] = [];
  readonly #sockets: Socket[] = [];
  /** Set while no computer reaches the hub. */
  isHubAway = false;
  calls = 0;

  constructor(root: string) {
    this.dataDir = join(root, "hub");
    mkdirSync(this.dataDir);
    this.hub = this.#computer(hubId);
    void this.hub.guests.handlers["guests.switch"]({ on: true }, call);
    this.hub.notices = [];
  }

  #computer(id: string): Computer {
    const computer = new Computer(this, id);
    this.#all.push(computer);
    return computer;
  }

  join(id: string): Computer {
    this.lines.set(id, randomBytes(16).toString("hex"));
    return this.#computer(id);
  }

  computerOf(line: string): string | undefined {
    return [...this.lines].find(([, own]) => own === line)?.[0];
  }

  ssh(id: string, signal?: AbortSignal): StandInSsh {
    this.calls++;
    const path = this.isHubAway ? undefined : join(this.dataDir, guestsSocketName);
    return new StandInSsh(path, this.lines.get(id), signal);
  }

  /** Moves the time on in steps, so that what a timer began can go on in between. */
  async pass(ms: number, step = Math.max(200, ms / 40)): Promise<void> {
    for (let left = ms; left > 0; left -= step) {
      this.clock.advance(Math.min(step, left));
      await settle(3);
    }
    await settle();
  }

  /** A computer that sends whatever a test wants. */
  async stranger(
    id: string,
    greeting = loansGreeting,
  ): Promise<{
    say: (...messages: (object | string)[]) => void;
    heard: () => string[];
    socket: Socket;
  }> {
    const socket = connect(join(this.dataDir, guestsSocketName));
    this.#sockets.push(socket);
    let text = "";
    socket.on("data", (chunk: Buffer) => (text += chunk.toString()));
    socket.on("error", () => {});
    socket.write(memberGreeting(this.lines.get(id)!) + greeting);
    await settle();
    return {
      socket,
      heard: () => text.split("\n").slice(0, -1),
      say: (...messages) => {
        for (const message of messages)
          socket.write(typeof message === "string" ? message : `${JSON.stringify(message)}\n`);
      },
    };
  }

  async end(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    for (const { guests } of this.#all.reverse()) await guests.stop();
    for (const { db } of this.#all) db.close();
  }
}
