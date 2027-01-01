import {
  computerLinksFeature,
  maxComputerAddresses,
  maxHostKeys,
  type ComputerLinks,
  type MethodName,
  type Params,
  type ShareTurn,
} from "@whaleshark/protocol";
import type { DesktopServer, ServerState } from "../desktop";
import type { MachineSummary } from "../machines";
import { askOver, type JoinProblem } from "./ask";
import { admitTimeoutMs, distinct, plain, type HubComputers } from "./computers";
import {
  createLinkedNotes,
  linkSwitches,
  type Confirmed,
  type LinkSwitch,
  type SwitchedOff,
} from "./linked-notes";

/** The agents of the computer `uses` may use the computer `takes`. */
export interface LinkPair {
  uses: string;
  takes: string;
}

export interface PairProblem {
  pair: LinkPair;
  /** The computer that a person has to look at. */
  at: string;
  problem: JoinProblem;
}

/** What the open connections and this app's own notes tell, by the ids of the servers. */
export interface LinkedPicture {
  states: ReadonlyMap<string, ComputerLinks>;
  /** The connected computers whose server knows no links. */
  old: ReadonlySet<string>;
  confirmed: Readonly<Record<LinkSwitch, ReadonlySet<string>>>;
  off: readonly SwitchedOff[];
  /** The switches that are being switched on, each as `switchKey` writes it. */
  switching: ReadonlySet<string>;
  waiting: readonly LinkPair[];
  problems: readonly PairProblem[];
  /** Why a computer did not do what the person switched, by computer. */
  refusals: ReadonlyMap<string, JoinProblem>;
}

export type LinkSettings = Pick<
  Params<"computerLinks.switch">,
  "most" | "shares" | "turn" | "atOnce"
>;

export type WorkChange = { shares: boolean } | { turn: ShareTurn } | { atOnce: number };

export const switchKey = (computer: string, which: LinkSwitch) => `${computer} ${which}`;

interface Followed {
  machine: string;
  server: DesktopServer;
  connection?: number;
  state?: ComputerLinks | undefined;
  knowsLinks: boolean;
  checkedHub?: string | null;
}

interface Open extends Followed {
  id: string;
  name: string;
  connection: number;
  state: ComputerLinks;
  followed: Followed;
}

type Links = ReadonlyMap<string, Open>;

export interface LinkedComputersOptions {
  hub: HubComputers;
  machines: () => readonly MachineSummary[];
  storage?: () => Storage;
}

const pairKey = ({ uses, takes }: LinkPair) => `${uses} ${takes}`;
const turned = ({ uses, takes }: LinkPair): LinkPair => ({ uses: takes, takes: uses });
const has = (list: readonly { computer: string }[], computer: string) =>
  list.some((one) => one.computer === computer);
const toOf = (links: Links, { uses, takes }: LinkPair) =>
  links.get(uses)?.state.to.find(({ computer }) => computer === takes);
const fromOf = (links: Links, { uses, takes }: LinkPair) =>
  links.get(takes)?.state.from.find(({ computer }) => computer === uses);

export function linkedRoute(
  from: ComputerLinks | undefined,
  to: ComputerLinks | undefined,
  pair: LinkPair,
) {
  const route = from?.to.find((entry) => entry.computer === pair.takes);
  return route &&
    route.state !== "new" &&
    to?.from.find((entry) => entry.computer === pair.uses)?.key === route.key
    ? route
    : undefined;
}
function isLinked(links: Links, pair: LinkPair): boolean {
  return !!linkedRoute(links.get(pair.uses)?.state, links.get(pair.takes)?.state, pair);
}

/** Whether another address or host key, which this app may know, can open the line again. */
function needsWay(links: Links, pair: LinkPair): boolean {
  const state = toOf(links, pair)?.state;
  return state === "unreachable" || state === "other-key";
}

/**
 * Links the person's computers, so that agents on one may work on another. A computer or a hub that
 * someone took over can say of itself what it likes, so only what the person switched on in this app
 * is ever linked.
 */
export function createLinkedComputers({ hub, machines, storage }: LinkedComputersOptions) {
  const notes = createLinkedNotes(storage);
  const followed = new Map<string, Followed>();
  const listeners = new Set<() => void>();
  const linking = new Set<string>();
  const waiting = new Map<string, { pair: LinkPair; timer: ReturnType<typeof setTimeout> }>();
  const problems = new Map<string, PairProblem>();
  const refusals = new Map<string, JoinProblem>();
  /** The two connections that each pair was last linked over. */
  const tried = new Map<string, string>();
  /** The entry that each computer was last asked to end, and over which connection. */
  const ended = new Map<string, string>();
  const ending = new Set<string>();
  /** The connection over which each computer was last told to switch off. */
  const told = new Map<string, number>();
  const telling = new Set<string>();
  /** The press that switches each one on. One that is no longer here was taken back. */
  const switching = new Map<string, symbol>();
  let isLooking = false;
  let hasNews = false;
  let picture = draw();

  const rowOf = ({ machine }: Followed) => machines().find(({ id }) => id === machine);
  const used = () => hub.choice.state().used;

  function openLinks(): Map<string, Open> {
    const open = new Map<string, Open>();
    const doubled = new Set<string>();
    for (const one of followed.values()) {
      const row = rowOf(one);
      const { connection, state } = one;
      if (row?.serverId === undefined || connection === undefined || !state) continue;
      if (open.has(row.serverId)) doubled.add(row.serverId);
      open.set(row.serverId, {
        ...one,
        id: row.serverId,
        name: row.name,
        connection,
        state,
        followed: one,
      });
    }
    for (const id of doubled) open.delete(id);
    return open;
  }

  const isGettingReady = (computer: string) =>
    [...followed.values()].some(
      (one) =>
        one.knowsLinks &&
        one.connection !== undefined &&
        !one.state &&
        rowOf(one)?.serverId === computer,
    );

  function draw(): LinkedPicture {
    const open = openLinks();
    const { uses, takes, off } = notes.read();
    const confirmed = (list: readonly Confirmed[]) =>
      new Set(
        list.flatMap(({ computer, machine }) => {
          const now = open.get(computer);
          return !now || now.machine === machine ? [computer] : [];
        }),
      );
    return {
      states: new Map([...open].map(([id, { state }]) => [id, state])),
      old: new Set(
        [...followed.values()].flatMap(
          (one) => (one.connection !== undefined && !one.knowsLinks && rowOf(one)?.serverId) || [],
        ),
      ),
      confirmed: { uses: confirmed(uses), takes: confirmed(takes) },
      off,
      switching: new Set(switching.keys()),
      waiting: [...waiting.values()].map(({ pair }) => pair),
      problems: [...problems.values()],
      refusals: new Map(refusals),
    };
  }

  function look() {
    hasNews = true;
    if (isLooking) return;
    isLooking = true;
    try {
      while (hasNews) {
        hasNews = false;
        act();
      }
    } finally {
      isLooking = false;
    }
    publish();
  }

  function publish() {
    picture = draw();
    for (const listener of listeners) listener();
  }

  function act() {
    if (notes.useHub(used())) {
      for (const key of waiting.keys()) stopWaiting(key);
      problems.clear();
      refusals.clear();
      tried.clear();
    }
    const open = openLinks();
    for (const one of open.values()) {
      const current = hub.picture().states.get(one.id)?.hub;
      if (current === one.followed.checkedHub) continue;
      one.followed.checkedHub = current;
      if (current !== undefined && current !== one.state.hub) void refresh(one, current).then(look);
    }
    for (const off of notes.read().off) finishSwitchingOff(off, open);
    if (used() === null) return;
    for (const one of open.values()) forgetWhatIsOff(one);
    const pairs = [...open.keys()].flatMap((uses) =>
      [...open.keys()].map((takes) => ({ uses, takes })),
    );
    for (const pair of pairs) linkOnce(pair, open);
    for (const { pair } of [...problems.values(), ...waiting.values()])
      if (!mayLink(pair, open)) forgetTry(pair);
    for (const one of open.values())
      for (const { computer } of [...one.state.to, ...one.state.from])
        if (isLeftover(one, computer, open)) void end(one, computer);
  }

  function ask<M extends MethodName>(one: Open, method: M, params: Params<M>) {
    return askOver(
      one,
      method,
      params,
      method === "computerLinks.admit" ? admitTimeoutMs : undefined,
    );
  }

  async function refresh(
    one: Open,
    changedHub?: string | null,
  ): Promise<ComputerLinks | undefined> {
    const reply = await ask(one, "computerLinks.subscribe", {});
    if (!("result" in reply) || one.followed.connection !== one.connection) return undefined;
    if (
      changedHub !== undefined &&
      (one.followed.checkedHub !== changedHub || one.followed.state !== one.state)
    )
      return undefined;
    one.followed.state = reply.result;
    return reply.result;
  }

  /** Undefined while the hub is not connected, or does not tell. */
  function members(): Set<string> | undefined {
    const id = used();
    const list = id === null ? undefined : hub.picture().states.get(id)?.members;
    return id !== null && list ? new Set([id, ...list.map(({ computer }) => computer)]) : undefined;
  }

  const isOfHub = ({ id, state }: Open) =>
    state.hub === used() && hub.picture().states.get(id)?.hub === used();

  /** Another device or the computer itself switched it off, so on again needs the person again. */
  function forgetWhatIsOff({ id, state }: Open) {
    const isRemoved = hub
      .picture()
      .states.get(used()!)
      ?.removed.some(({ computer }) => computer === id);
    for (const which of linkSwitches)
      if (isRemoved || (state.hub === used() && !state[which]))
        if (!switching.has(switchKey(id, which))) notes.forget(which, id);
  }

  // Switching off.

  function finishSwitchingOff(off: SwitchedOff, open: Links) {
    const { computer } = off;
    const one = open.get(computer);
    if (one && one.state.hub !== off.hub) return notes.clearOff(computer, linkSwitches);
    if (telling.has(computer) || (!one && isGettingReady(computer))) return;
    if (one && told.get(computer) !== one.connection) {
      told.set(computer, one.connection);
      return void tell(off, one);
    }
    for (const other of open.values()) {
      const { hub: theirs, to, from } = other.state;
      if (other.id === computer || theirs !== off.hub) continue;
      if ((off.takes && has(to, computer)) || (off.uses && has(from, computer)))
        void end(other, computer, true);
    }
  }

  async function tell({ computer, hub: id, uses, takes }: SwitchedOff, one: Open) {
    telling.add(computer);
    const reply = await ask(one, "computerLinks.switch", {
      hub: id,
      ...(uses && { uses: false }),
      ...(takes && { takes: false }),
    });
    const state = "result" in reply ? await refresh(one) : undefined;
    const sent = linkSwitches.filter((which) => (which === "uses" ? uses : takes));
    if (state)
      notes.clearOff(
        computer,
        sent.filter((which) => !state[which]),
      );
    const left = notes.offOf(computer);
    if (left && linkSwitches.some((which) => left[which] && !sent.includes(which)))
      told.delete(computer);
    if ("problem" in reply && reply.problem) refusals.set(computer, reply.problem);
    else if (state && left && sent.some((which) => left[which] && state[which]))
      refusals.set(computer, {
        message: "It did not switch this off. Your other computers no longer work with it.",
      });
    telling.delete(computer);
    look();
  }

  // Ending what is left over.

  function isLeftover(one: Open, other: string, open: Links): boolean {
    if (one.state.hub !== used() || other === one.id) return false;
    if (isChanging(one.id) || isChanging(other)) return false;
    const goes: LinkPair = { uses: one.id, takes: other };
    const comes = turned(goes);
    const to = toOf(open, goes);
    if (!to && !fromOf(open, comes)) return false;
    const all = members();
    if (all && !(all.has(one.id) && all.has(other))) return true;
    const their = open.get(other);
    if (!their || their.state.hub !== used() || isWorkingOn(goes) || isWorkingOn(comes))
      return false;
    if (to && !their.state.takes) return true;
    if (to && to.state !== "new" && fromOf(open, goes)?.key !== to.key) return true;
    return !!fromOf(open, comes) && !their.state.uses;
  }

  const isChanging = (computer: string) =>
    !!notes.offOf(computer) ||
    linkSwitches.some((which) => switching.has(switchKey(computer, which)));
  const isWorkingOn = (pair: LinkPair) => linking.has(pairKey(pair)) || waiting.has(pairKey(pair));

  /** With `out` a person switched the other one off. Otherwise both are asked again first. */
  async function end(one: Open, other: string, out = false) {
    const goes: LinkPair = { uses: one.id, takes: other };
    const both = [goes, turned(goes)];
    const at = pairKey(goes);
    const open = openLinks();
    const entry = [
      one.connection,
      toOf(open, goes)?.key,
      fromOf(open, turned(goes))?.key,
      out,
    ].join(" ");
    if (ending.has(at) || ended.get(at) === entry) return;
    ending.add(at);
    if (!out) {
      const their = open.get(other);
      await Promise.all([refresh(one), their && refresh(their)]);
    }
    const now = openLinks();
    const still = now.get(one.id);
    if (still?.connection === one.connection && (out || isLeftover(still, other, now))) {
      ended.set(at, entry);
      const good = both.filter((pair) => isLinked(now, pair));
      const reply = await ask(still, "computerLinks.end", {
        computer: other,
        ...(out && { out }),
      });
      if ("result" in reply) for (const pair of good) tried.delete(pairKey(pair));
    }
    ending.delete(at);
    look();
  }

  // Linking.

  function mayLink({ uses, takes }: LinkPair, open: Links): boolean {
    const asks = open.get(uses);
    const works = open.get(takes);
    const all = members();
    if (!asks || !works || uses === takes || !all?.has(uses) || !all.has(takes)) return false;
    if (!isOfHub(asks) || !isOfHub(works) || isChanging(uses) || isChanging(takes)) return false;
    if (asks.state.out.includes(takes) || works.state.out.includes(uses)) return false;
    return (
      asks.state.uses &&
      works.state.takes &&
      notes.isConfirmed("uses", uses, asks.machine) &&
      notes.isConfirmed("takes", takes, works.machine)
    );
  }

  const connectionsOf = ({ uses, takes }: LinkPair, open: Links) =>
    [open.get(uses), open.get(takes)].map((one) => `${one?.machine} ${one?.connection}`).join(" ");

  function linkOnce(pair: LinkPair, open: Links) {
    const key = pairKey(pair);
    if (isLinked(open, pair) && !needsWay(open, pair)) return forgetTry(pair);
    const connections = connectionsOf(pair, open);
    if (isWorkingOn(pair) || tried.get(key) === connections || !mayLink(pair, open)) return;
    if (ending.has(key) || ending.has(pairKey(turned(pair)))) return;
    tried.set(key, connections);
    void link(pair);
  }

  async function link(pair: LinkPair) {
    const key = pairKey(pair);
    if (linking.has(key)) return;
    linking.add(key);
    forgetTry(pair);
    publish();
    const problem = await tryToLink(pair);
    linking.delete(key);
    if (problem && mayLink(pair, openLinks())) {
      if ("waitMs" in problem) linkLater(pair, problem.waitMs);
      else problems.set(key, problem);
    }
    look();
  }

  function linkLater(pair: LinkPair, ms: number) {
    const key = pairKey(pair);
    const timer = setTimeout(() => {
      waiting.delete(key);
      void link(pair);
    }, ms);
    waiting.set(key, { pair, timer });
  }

  function stopWaiting(key: string) {
    clearTimeout(waiting.get(key)?.timer);
    waiting.delete(key);
  }

  function forgetTry(pair: LinkPair) {
    stopWaiting(pairKey(pair));
    problems.delete(pairKey(pair));
  }

  async function tryToLink(pair: LinkPair): Promise<PairProblem | { waitMs: number } | undefined> {
    const { uses, takes } = pair;
    const open = openLinks();
    const connections = connectionsOf(pair, open);
    const asks = open.get(uses);
    const works = open.get(takes);
    const hubId = used();
    const isStill = () => {
      const now = openLinks();
      return used() === hubId && connectionsOf(pair, now) === connections && mayLink(pair, now);
    };
    const problemAt = (at: string, problem: JoinProblem | undefined) =>
      problem && { pair, at, problem };
    if (hubId === null || !asks || !works || !isStill()) return undefined;

    const way = await hub.wayTo(works.machine);
    if (!isStill()) return undefined;
    if (!way?.hostKeys.length)
      return problemAt(takes, {
        message: `This app has no host key for ${works.name}. Connect to it with ssh in a terminal once, then try again.`,
      });
    const made = await ask(asks, "computerLinks.key", { hub: hubId, computer: takes });
    if (!("result" in made)) return problemAt(uses, made.problem);
    if (!isStill()) return undefined;
    const admission = await ask(works, "computerLinks.admit", {
      hub: hubId,
      computer: uses,
      name: plain(asks.name),
      key: made.result.key,
    });
    if (!("result" in admission)) return problemAt(takes, admission.problem);
    const admitted = admission.result;
    if (admitted.state === "failed") {
      const { message, command, waitMs } = admitted;
      if (waitMs !== undefined) return { waitMs };
      return problemAt(takes, { message, ...(command !== undefined && { command }) });
    }
    if (!isStill() || toOf(openLinks(), pair)?.state === "open") return undefined;
    const joined = await ask(asks, "computerLinks.join", {
      hub: hubId,
      computer: takes,
      name: plain(works.name),
      user: admitted.user,
      addresses: distinct([...way.addresses, ...admitted.addresses], maxComputerAddresses),
      hostKeys: distinct(way.hostKeys, maxHostKeys),
    });
    return "result" in joined ? undefined : problemAt(uses, joined.problem);
  }

  // What the person does.

  /** Lets the pairs of a computer be tried again. */
  function startOver(computer: string) {
    refusals.delete(computer);
    for (const key of tried.keys()) if (key.split(" ").includes(computer)) tried.delete(key);
    for (const { pair } of [...problems.values(), ...waiting.values()])
      if (pair.uses === computer || pair.takes === computer) forgetTry(pair);
  }

  function switchOff(computer: string, which: LinkSwitch) {
    const hubId = used();
    if (hubId === null) return;
    startOver(computer);
    told.delete(computer);
    switching.delete(switchKey(computer, which));
    notes.switchOff(which, computer, hubId);
    look();
  }

  async function switchOn(computer: string, which: LinkSwitch) {
    const hubId = used();
    const one = openLinks().get(computer);
    const key = switchKey(computer, which);
    if (hubId === null || !one || one.state.hub !== hubId) return;
    notes.clearOff(computer, [which]);
    if (switching.has(key)) return;
    const press = Symbol(key);
    switching.set(key, press);
    startOver(computer);
    publish();
    const isWanted = () => used() === hubId && switching.get(key) === press;
    const refusal = await allowAndSwitchOn(one, which, hubId, isWanted);
    if (switching.get(key) !== press) return;
    if (refusal) refusals.set(computer, refusal);
    switching.delete(key);
    look();
  }

  async function allowAndSwitchOn(
    one: Open,
    which: LinkSwitch,
    hubId: string,
    isWanted: () => boolean,
  ): Promise<JoinProblem | undefined> {
    const others = [...openLinks().values()].filter(({ state }) => state.out.includes(one.id));
    const own = one.state.out.filter((computer) => !notes.offOf(computer));
    await Promise.all([
      ...others.map((other) => ask(other, "computerLinks.allow", { computer: one.id })),
      ...own.map((computer) => ask(one, "computerLinks.allow", { computer })),
    ]);
    if (!isWanted()) return undefined;
    const reply = await ask(one, "computerLinks.switch", { hub: hubId, [which]: true });
    if (!isWanted()) return undefined;
    if (!("result" in reply))
      return reply.problem ?? { message: "The connection ended before this was switched on." };
    notes.confirm(which, { computer: one.id, machine: one.machine });
    await refresh(one);
    return undefined;
  }

  function follow(machine: string, server: DesktopServer): () => void {
    const one: Followed = { machine, server, knowsLinks: false };
    let isStateSeen = false;
    followed.set(machine, one);

    async function subscribe() {
      const { connection } = one;
      const outcome = await server.request("computerLinks.subscribe", {});
      if (outcome.outcome !== "result" || outcome.connection !== connection) return;
      if (one.connection !== connection || one.state) return;
      one.state = outcome.result;
      look();
    }

    function onState(state: ServerState) {
      const next = state.state === "connected" ? state.connection : undefined;
      if (next === one.connection) return;
      one.connection = next;
      one.checkedHub = undefined;
      one.state = undefined;
      one.knowsLinks = state.state === "connected" && state.features.includes(computerLinksFeature);
      if (one.knowsLinks) void subscribe();
      look();
    }

    const stops = [
      server.onStateChange((state) => {
        isStateSeen = true;
        onState(state);
      }),
      server.onEvent((event) => {
        if (event.kind === "invalid") {
          if (one.connection === undefined || !one.knowsLinks) return;
          one.state = undefined;
          return void subscribe();
        }
        if (event.name !== "computerLinks.changed" || event.connection !== one.connection) return;
        one.state = event.data;
        look();
      }),
    ];
    void server.getState().then((state) => {
      if (!isStateSeen) onState(state);
    });
    return () => {
      isStateSeen = true;
      for (const stop of stops) stop();
      if (followed.get(machine) === one) followed.delete(machine);
      look();
    };
  }

  const stop = hub.subscribe(look);

  return {
    follow,
    picture: () => picture,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** The person pressed a switch. Only a connected computer can be switched on. */
    async press(computer: string, which: LinkSwitch, isOn: boolean) {
      if (isOn) await switchOn(computer, which);
      else switchOff(computer, which);
    },

    /** Changes what goes with the switches of a connected computer. */
    async set(computer: string, change: LinkSettings) {
      const hubId = used();
      const one = openLinks().get(computer);
      if (hubId === null || !one || one.state.hub !== hubId) return;
      refusals.delete(computer);
      const reply = await ask(one, "computerLinks.switch", { hub: hubId, ...change });
      if ("problem" in reply && reply.problem) refusals.set(computer, reply.problem);
      else await refresh(one);
      look();
    },

    async copySetting(computer: string, expected: ComputerLinks, change: WorkChange) {
      const hubId = used();
      const one = openLinks().get(computer);
      if (
        hubId === null ||
        !one?.knowsLinks ||
        one.state !== expected ||
        !isOfHub(one) ||
        members()?.has(computer) === false ||
        isChanging(computer)
      )
        return "Skipped because the connection or work settings changed";
      const { shares, turn, atOnce, uses, takes } = one.state;
      if (shares === undefined || turn === undefined || !atOnce)
        return "Skipped because the server is too old";
      const takesWork = takes || (uses && shares);
      const eligible =
        "shares" in change
          ? uses && shares !== change.shares
          : "turn" in change
            ? takesWork && turn !== change.turn
            : takesWork && turn !== "never" && (atOnce.chosen ?? atOnce.bySize) !== change.atOnce;
      if (!eligible) return "Skipped because the work settings changed";
      refusals.delete(computer);
      const reply = await one.server.request(
        "computerLinks.switch",
        { hub: hubId, ...change },
        { connection: one.connection },
      );
      if (reply.outcome === "error") return `Refused · ${reply.message}`;
      if (reply.outcome === "failure" && reply.reason === "not_connected")
        return "Skipped · Not connected";
      if (reply.outcome !== "result" || reply.connection !== one.connection)
        return "Save unconfirmed";
    },

    /**
     * Asks a computer that shares its work where a new session has the most room. Undefined when
     * the connection ended.
     */
    async choose(computer: string, wanted: Omit<Params<"computerLinks.choose">, "hub">) {
      const one = openLinks().get(computer);
      const hub = one?.state.hub;
      if (!one || !hub) return undefined;
      const reply = await ask(one, "computerLinks.choose", { hub, ...wanted });
      if ("result" in reply) return reply.result;
      return reply.problem && { state: "none" as const, message: reply.problem.message };
    },

    /** The person agrees here to what another device switched on. It changes nothing there. */
    confirm(computer: string, switches: readonly LinkSwitch[]) {
      const one = openLinks().get(computer);
      if (!one || used() === null || one.state.hub !== used()) return;
      for (const which of switches)
        if (one.state[which] && !notes.offOf(computer)?.[which])
          notes.confirm(which, { computer, machine: one.machine });
      startOver(computer);
      look();
    },

    retry(pairs: readonly LinkPair[]) {
      for (const pair of pairs) tried.delete(pairKey(pair));
      look();
    },

    close() {
      stop();
      for (const key of waiting.keys()) stopWaiting(key);
    },
  };
}

export type LinkedComputers = ReturnType<typeof createLinkedComputers>;
