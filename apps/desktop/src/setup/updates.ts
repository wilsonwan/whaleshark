import { isReleaseVersion, releaseKind } from "../../../../scripts/release-manifest";
import { gone, type MachineRegistry } from "../ssh/machines";
import { localMachine, type ConnectionState } from "../server-state";
import { serverBusy, serverIdle, type ActivityCheck, type Reply, type Setup } from "./actions";
import type { LeftVersion } from "./left-version";
import { compare, mayGiveWayTo, tooOld, version } from "./probe";

/** Where the update of the server of one computer stands. Absent when there is none to do. */
export type UpdateStage =
  /** With `asks`, nobody can tell whether something runs there, so the person has to say. */
  | { state: "older"; asks: boolean }
  /** Goes on when the work there is done. With `keepOpen`, only while the app is open. */
  | {
      state: "waiting";
      busy: boolean;
      keepOpen: boolean;
      automatic?: boolean;
      updateId?: string;
      problem?: string;
    }
  | { state: "updating"; keepOpen: boolean; phase?: "preparing" | "restarting" }
  | { state: "failed"; problem: string; asks: boolean };

type Target = NonNullable<ReturnType<MachineRegistry["target"]>>;

interface Options {
  registry: MachineRegistry;
  remoteOnly?: boolean;
  setup: Setup;
  left?: Pick<LeftVersion, "is">;
}

const soonMs = 3_000;
const awayMs = 10_000;
const laterMs = 60_000;
const mostLooks = 3;

function running(state: ConnectionState) {
  const told =
    state.state === "connected" || state.state === "incompatible" ? state.server.version : "";
  return version(told) ? told : undefined;
}

/** Whether something runs there that an update stops, or undefined when nobody can tell. */
async function busyThere({ connection }: Target): Promise<boolean | undefined> {
  const activity = connection.directory.activity;
  if (activity === "unknown") return undefined;
  if (activity === "busy") return true;
  return serverBusy(connection);
}

/** Follows the server of one computer, and updates it with one press or by itself. */
class ServerUpdate {
  readonly target: Target;
  #options: Options;
  #failure?: { updateId: string | undefined; problem: string };
  #pressed = false;
  #restarting = false;
  #quiet?: { connection: number; id: string };
  /** The connections on which that computer was asked, and on which an update was begun by itself. */
  #looked?: number | "old";
  #looks = 0;
  #begun?: number;
  #away = 0;
  #due = Infinity;
  #timer?: ReturnType<typeof setTimeout>;
  #closed = false;
  #stepping = false;
  #again = false;

  constructor(options: Options, target: Target) {
    this.#options = options;
    this.target = target;
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
  }

  get #carried() {
    return this.#options.setup.carriedVersion(this.target.id);
  }

  get stage(): UpdateStage | undefined {
    const { setup } = this.#options;
    const { id, connection, active } = this.target;
    const { pageState: state } = connection;
    const carried = this.#carried;
    if (!carried) return;
    const own = setup.updating(id);
    const busy = connection.directory.activity === "busy";
    if (own === "waiting") return { state: "waiting", busy, keepOpen: true };
    if (own === "installing") return { state: "updating", keepOpen: true };
    if (own) return { state: "updating", keepOpen: true, phase: own };
    if (!active) return;
    const there = running(state);
    const asks = tooOld(state);
    const { update, result, current } = setup.seen(id) ?? {};
    const failure = this.#failure?.updateId === update?.id ? this.#failure?.problem : undefined;
    const newer = [there, current].some((one) => version(one) && compare(one, carried) > 0);
    const older = !newer && (asks || (there !== undefined && compare(there, carried) < 0));
    const connected = state.state === "connected";
    if (connected && !older && update?.state !== "wait") return;
    if (this.#restarting) return { state: "updating", keepOpen: false, phase: "restarting" };
    if (update) {
      if (update.state === "wait")
        return {
          state: "waiting",
          busy:
            busy ||
            (update.by === "itself" &&
              (state.state !== "connected" ||
                this.#quiet?.connection !== state.connection ||
                this.#quiet.id !== update.id)),
          keepOpen: false,
          updateId: update.id,
          ...(failure && { problem: failure }),
          ...(update.by === "itself" && { automatic: true }),
        };
      if (update.state === "download")
        return { state: "updating", keepOpen: false, phase: "preparing" };
      if (update.state === "install") return { state: "updating", keepOpen: false };
      return { state: "updating", keepOpen: false, phase: "restarting" };
    }
    if (!older) return;
    if (this.#pressed) return { state: "updating", keepOpen: false, phase: "preparing" };
    const problem =
      failure ??
      (result?.outcome === "failed" && compare(result.version, carried) === 0
        ? result.problem || "The new server did not start."
        : undefined);
    return problem === undefined
      ? { state: "older", asks }
      : { state: "failed", problem: problem.slice(0, 4000), asks };
  }

  /** The one press. With `now` it does not wait until nothing runs there. */
  async press(now: boolean) {
    if (this.#pressed) return;
    const { setup } = this.#options;
    const { id } = this.target;
    const updateId = setup.seen(id)?.update?.id;
    this.#pressed = true;
    this.#failure = undefined;
    this.#publish();
    try {
      const reply = await setup.handOver(id, "person", now);
      if (this.#closed) return;
      this.#report(reply.notTaken ? await this.#stay(now) : reply, updateId);
    } finally {
      this.#pressed = false;
      this.check();
    }
  }

  #report(reply: Reply, updateId?: string) {
    if (!reply.ok) this.#restarting = false;
    this.#failure = reply.ok ? undefined : { updateId, problem: reply.message.slice(0, 4000) };
  }

  /** Does the update from here, for a computer that cannot do it alone. */
  async #stay(now: boolean) {
    const { setup } = this.#options;
    const { id, connection } = this.target;
    if (tooOld(connection.state)) return setup.invoke("update", id, "now", now);
    const idle = connection.directory.activity === "idle" && (await serverIdle(connection));
    if (this.#closed) return { ok: false as const, message: gone };
    return setup.invoke("update", id, idle ? "now" : "idle");
  }

  #checked?: ActivityCheck;

  async stops() {
    const { directory } = this.target.connection;
    const checked = { revision: directory.revision, sessions: directory.busySessions };
    const busy = await busyThere(this.target);
    this.#checked = { ...checked, busy };
    return busy;
  }

  hurry() {
    const { setup } = this.#options;
    const { id } = this.target;
    const checked = this.#checked;
    this.#checked = undefined;
    const { directory } = this.target.connection;
    if (
      checked &&
      (checked.revision !== directory.revision ||
        directory.busySessions.some((id) => !checked.sessions.includes(id)))
    )
      return { ok: false as const, message: "The work changed. Check again." };
    return setup.hurry(id, checked);
  }

  cancel() {
    this.#checked = undefined;
    const { setup } = this.#options;
    const { id } = this.target;
    return setup.updating(id) ? setup.invoke("cancelUpdate", id) : setup.cancelHanded(id);
  }

  #publish() {
    const stage = this.stage;
    if (stage?.state === "updating" && stage.keepOpen && stage.phase === "restarting")
      this.#restarting = true;
    this.#options.registry.setUpdate(this.target.id, stage);
  }

  check() {
    if (this.#closed || this.target.signal.aborted) return;
    this.#publish();
    if (this.#stepping) {
      this.#again = true;
      return;
    }
    this.#stepping = true;
    void this.#steps().finally(() => {
      this.#stepping = false;
    });
  }

  async #steps() {
    let pause: number | undefined;
    do {
      this.#again = false;
      pause = await this.#step();
      if (this.#closed || this.target.signal.aborted) return;
      this.#publish();
    } while (this.#again);
    this.#schedule(pause);
  }

  #schedule(pause: number | undefined) {
    if (pause === undefined) {
      clearTimeout(this.#timer);
      this.#due = Infinity;
      return;
    }
    const due = Date.now() + pause;
    if (due >= this.#due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => {
      this.#due = Infinity;
      void this.#look().finally(() => this.check());
    }, pause);
    this.#timer.unref?.();
  }

  async #look() {
    const { setup } = this.#options;
    const { id, connection } = this.target;
    const before = setup.seen(id)?.update;
    const reply = await setup.look(id);
    if (this.#closed) return false;
    if (before && !setup.seen(id)?.update && connection.pageState.state !== "connected")
      await this.#options.registry.retry(id, "background", {
        route: this.target.route,
        selection: undefined,
      });
    return reply.ok;
  }

  /** Does what is due now, and returns when to look again when nothing changes before. */
  async #step(): Promise<number | undefined> {
    const { id, connection, active } = this.target;
    const { pageState: state } = connection;
    const carried = this.#carried;
    if (!carried || !active || state.state === "needs-person") return;
    const { setup } = this.#options;
    const there = running(state);
    const update = () => setup.seen(id)?.update;
    if (state.state !== "connected" && !tooOld(state)) {
      if (!update()) return;
      connection.expectStart();
      return Math.min(awayMs * 2 ** this.#away++, laterMs);
    }
    if (state.state === "connected") {
      this.#away = 0;
      if (there === undefined) return;
      const waiting = update();
      if (waiting?.state === "wait" && waiting.by === "itself")
        this.#quiet = (await serverIdle(connection))
          ? { connection: state.connection, id: waiting.id }
          : undefined;
      if (compare(there, carried) >= 0) {
        this.#failure = undefined;
        this.#restarting = false;
        return waiting ? soonMs : undefined;
      }
      connection.directory.watch();
    }
    const key = state.state === "connected" ? state.connection : "old";
    if (this.#looked !== key) {
      const isKnown = (await this.#look()) || ++this.#looks >= mostLooks;
      if (this.#closed) return;
      if (!isKnown) return soonMs;
      this.#looks = 0;
      this.#looked = key;
      this.#restarting = false;
    }
    const seen = update();
    if (state.state !== "connected" || there === undefined) return seen ? awayMs : undefined;
    const mayBegin = this.#begun !== state.connection && this.#isAllowed(there, carried);
    if (seen && !(mayBegin && mayGiveWayTo(seen, carried))) {
      if (seen.state !== "wait" && seen.state !== "download") connection.expectStart();
      return soonMs;
    }
    if (!mayBegin) return;
    this.#begun = state.connection;
    if (
      id === localMachine &&
      (await connection.request("server.activity", {})).outcome !== "result"
    )
      return;
    if (this.#closed) return;
    this.#report(await setup.handOver(id, "background"), seen?.id);
    this.#again = true;
    return;
  }

  #isAllowed(there: string, carried: string) {
    const { id, connection } = this.target;
    const { activity, updateByItself } = connection.directory;
    if (activity === "unknown") return false;
    const isOwn = id === localMachine;
    return (
      (isOwn ? updateByItself !== false : updateByItself === true) &&
      isReleaseVersion(there) &&
      isReleaseVersion(carried) &&
      releaseKind(there) === releaseKind(carried) &&
      !(isOwn && this.#options.left?.is(carried))
    );
  }
}

/** Keeps every connected server as new as the app, and answers the page about it. */
export class ServerUpdates {
  #options: Options;
  #servers = new Map<string, ServerUpdate>();
  #off: () => void;

  constructor(options: Options) {
    this.#options = options;
    this.#off = options.registry.machines.onChange(() => this.#sync());
    options.setup.changed = (id) => this.#servers.get(id)?.check();
    this.#sync();
  }

  close() {
    this.#off();
    for (const server of this.#servers.values()) server.close();
    this.#servers.clear();
  }

  #sync() {
    const { registry } = this.#options;
    const ids = new Set(registry.list().map(({ id }) => id));
    if (this.#options.remoteOnly) ids.delete(localMachine);
    for (const [id, server] of this.#servers) {
      const target = registry.target(id);
      if (
        ids.has(id) &&
        target?.signal === server.target.signal &&
        target.active === server.target.active
      )
        continue;
      server.close();
      this.#servers.delete(id);
    }
    for (const id of ids) {
      const target = registry.target(id);
      if (target && !this.#servers.has(id))
        this.#servers.set(id, new ServerUpdate(this.#options, target));
      this.#servers.get(id)?.check();
    }
  }

  /** What the page asks of the servers. All but the updates goes on to `Setup`. */
  async invoke(
    action: unknown,
    id: unknown,
    ...args: unknown[]
  ): Promise<Reply & { busy?: boolean }> {
    const { setup } = this.#options;
    const [argument] = args;
    if (
      action !== "update" &&
      action !== "hurryUpdate" &&
      action !== "cancelUpdate" &&
      action !== "updateStops"
    )
      return setup.invoke(action, id, ...args);
    const server = typeof id === "string" ? this.#servers.get(id) : undefined;
    if (!server) return { ok: false, message: gone };
    if (
      args.length > (action === "updateStops" ? 0 : 1) ||
      (action === "update" && argument !== undefined && argument !== "now")
    )
      return { ok: false, message: "Invalid setup request." };
    if ((action === "hurryUpdate" || action === "cancelUpdate") && args.length) {
      const stage = server.stage;
      if (stage?.state !== "waiting" || stage.updateId !== argument)
        return { ok: false, message: "The waiting update changed. Check again." };
    }
    if (action === "update") {
      await server.press(argument === "now");
      return { ok: true };
    }
    if (action === "hurryUpdate") return server.hurry();
    if (action === "cancelUpdate") return server.cancel();
    const busy = await server.stops();
    return { ok: true, ...(busy !== undefined && { busy }) };
  }
}
