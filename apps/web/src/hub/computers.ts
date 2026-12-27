import {
  hubFeature,
  hubDevicesFeature,
  hubMcpFeature,
  hubMethods,
  hubReachFeature,
  maxComputerAddresses,
  maxHostKeys,
  type HubState,
  type ListedComputer,
  type MethodName,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import type { DesktopServer, ServerState } from "../desktop";
import type { DesktopMachines, HubWay, MachineSummary, TrustedWay } from "../machines";
import { ownKept } from "../saved-settings";
import { askOver, type JoinProblem } from "./ask";
import { createHubDevices } from "./devices";
import type { HubChoice, NamedComputer } from "./choice";

/** The hub tries its own SSH server with the new key before it answers. */
export const admitTimeoutMs = 60_000;

const isSharing = (method: McpChange) => method === "hub.mcpAdd" || method === "hub.mcpShare";

/** What the open connections tell of the hub, by the ids of the servers. */
export interface HubPicture {
  states: ReadonlyMap<string, HubState>;
  /** The connected computers whose server knows no hub. */
  old: ReadonlySet<string>;
  /** The connected computers that can use MCP servers of a hub, and run them as the hub. */
  withMcp: ReadonlySet<string>;
  /** The connected computers that a hub can lead to, and that lead to others as the hub. */
  withReach: ReadonlySet<string>;
  joining: ReadonlySet<string>;
  /** The computers that join by themselves once the hub can take them. */
  waiting: ReadonlySet<string>;
  problems: ReadonlyMap<string, JoinProblem>;
}

interface Followed {
  machine: string;
  server: DesktopServer;
  connection?: number;
  state?: HubState;
  isOld: boolean;
  hasMcp: boolean;
  hasReach: boolean;
  hasDevices: boolean;
}

interface Talking extends Followed {
  row: MachineSummary;
  connection: number;
  state: HubState;
}

type McpChange = Extract<MethodName, `hub.mcp${string}`>;
export type McpAnswer<M extends McpChange> = { result: Result<M> } | { message: string };

export interface HubComputersOptions {
  choice: HubChoice;
  desktop?: Pick<DesktopMachines, "device">;
  discover?: (computers: ListedComputer[]) => void;
  machines: () => readonly MachineSummary[];
  onMachines: (listener: () => void) => () => void;
  /** How this computer gets to a saved connection, with host keys it accepts there already. */
  trustedWay: (connection: string) => Promise<TrustedWay | undefined>;
  /** The person's computers that this app has no connection to. */
  others: () => readonly ListedComputer[];
  settings: {
    /** Whether a connected computer has every setting as this app has it. */
    isSame: (connection: string) => boolean;
    subscribe: (listener: () => void) => () => void;
  };
  /**
   * Tells the app which computers the hub leads to now: none while it is not connected, and null
   * when this app does not use it for that.
   */
  setHubWay: (way: HubWay | null) => void;
}

const noKey: JoinProblem = {
  message:
    "This app has no host key for the hub. Connect to the hub with ssh in a terminal once, then try again.",
};

const nameSchema = hubMethods["hub.remove"].params.shape.name;
export const plain = (name: string) => nameSchema.safeParse(name).data ?? "Computer";

export function distinct<T>(items: readonly T[], max: number): T[] {
  const seen = new Map(items.map((item) => [JSON.stringify(item), item]));
  return [...seen.values()].slice(0, max);
}

/** Joins the computers this app is connected to with the hub that is used in this app. */
export function createHubComputers({
  choice,
  desktop,
  discover = () => {},
  machines,
  onMachines,
  trustedWay,
  others,
  settings,
  setHubWay,
}: HubComputersOptions) {
  const devices = createHubDevices(desktop, discover, talking);
  const followed = new Map<string, Followed>();
  const listeners = new Set<() => void>();
  const joining = new Set<string>();
  const addBack = new Set<string>();
  const problems = new Map<string, JoinProblem>();
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  /** The two connections that each computer was last joined over. */
  const tried = new Map<string, string>();
  /** The connection over which each computer was last asked to be reached through the hub. */
  const askedToReach = new Map<string, number>();
  let way = "";
  let picture = draw();

  const rowOf = ({ machine }: Followed) => machines().find(({ id }) => id === machine);

  /** The computers that this device knows, also those it has no connection to. */
  function known(): NamedComputer[] {
    const own = machines().flatMap(({ serverId, name }) =>
      serverId === undefined ? [] : [{ computer: serverId, name: plain(name) }],
    );
    const owned = new Set(own.map(({ computer }) => computer));
    return [
      ...own,
      ...others().flatMap(({ id, name }) => (owned.has(id) ? [] : [{ computer: id, name }])),
    ];
  }

  const nameOf = (id: string) => known().find(({ computer }) => computer === id)?.name;

  function talking(): Map<string, Talking> {
    const found = new Map<string, Talking>();
    for (const one of followed.values()) {
      const row = rowOf(one);
      const { connection, state } = one;
      if (row?.serverId !== undefined && connection !== undefined && state)
        found.set(row.serverId, { ...one, row, connection, state });
    }
    return found;
  }

  function draw(): HubPicture {
    return {
      states: new Map([...talking()].map(([id, { state }]) => [id, state])),
      old: new Set(
        [...followed.values()].flatMap((one) => (one.isOld && rowOf(one)?.serverId) || []),
      ),
      withMcp: new Set(
        [...followed.values()].flatMap((one) => (one.hasMcp && rowOf(one)?.serverId) || []),
      ),
      withReach: new Set(
        [...followed.values()].flatMap((one) => (one.hasReach && rowOf(one)?.serverId) || []),
      ),
      joining: new Set(joining),
      waiting: new Set(waiting.keys()),
      problems: new Map(problems),
    };
  }

  function stopWaiting(computer: string) {
    clearTimeout(waiting.get(computer));
    waiting.delete(computer);
  }

  function forgetTries() {
    for (const computer of waiting.keys()) stopWaiting(computer);
    problems.clear();
    tried.clear();
    addBack.clear();
  }

  function publish() {
    picture = draw();
    for (const listener of listeners) listener();
  }

  function look() {
    const open = talking();
    const earlier = choice.earlier();
    if (earlier !== undefined)
      choice.cleaned([...open].flatMap(([id, { state }]) => (state.hub === earlier ? [] : [id])));
    const { used } = choice.state();
    const hub = used === null ? undefined : open.get(used);
    if (used === null) forgetTries();
    else if (hub) joinAll(used, hub, open);
    reachAll(open);
    devices.follow(used, open);
    publish();
  }

  /**
   * Switches it on at the hub and at every computer that has the settings as they are here, once for
   * each connection: a computer that ends it later does so because another device says so.
   */
  function reachAll(open: ReadonlyMap<string, Talking>) {
    const { used, reach } = choice.state();
    const hub = used === null ? undefined : open.get(used);
    if (used === null || !reach.isUsed) askedToReach.clear();
    else
      for (const [id, one] of open) {
        const { hub: theirs, reach: asHub, reachHere } = one.state;
        const part = id === used ? asHub : reachHere;
        if (!one.hasReach || theirs !== used || !part || part.on) continue;
        if ((id !== used && reach.leftOut.includes(id)) || !settings.isSame(one.machine)) continue;
        if (askedToReach.get(id) === one.connection) continue;
        askedToReach.set(id, one.connection);
        void ask(one, "hub.reach", { hub: used, on: true });
      }
    const row = machines().find(({ serverId }) => serverId === used);
    if (reach.isUsed && !row) return;
    const led = hub?.state.reach?.on ? hub.state.reach.computers : [];
    const next: HubWay | null =
      reach.isUsed && row
        ? { hub: row.id, computers: led.filter((id) => !reach.leftOut.includes(id)) }
        : null;
    if (JSON.stringify(next) === way) return;
    way = JSON.stringify(next);
    setHubWay(next);
  }

  function stopReaching(which: (computer: string) => boolean) {
    const { used } = choice.state();
    if (used === null) return;
    for (const [id, one] of talking())
      if (which(id) && one.hasReach && one.state.hub === used)
        void ask(one, "hub.reach", { hub: used, on: false });
  }

  function joinAll(id: string, hub: Talking, open: ReadonlyMap<string, Talking>) {
    const { members } = hub.state;
    if (!members) return;
    for (const computer of addBack)
      if (!hub.state.removed.some((gone) => gone.computer === computer)) addBack.delete(computer);
    const removed = hub.state.removed.filter(({ computer }) => !addBack.has(computer));
    choice.told(
      members.map(({ computer, name }) => ({ computer, name })),
      removed,
    );
    for (const [computer, one] of open) {
      const { hub: theirs, link } = one.state;
      if (computer === id || theirs !== id || removed.some((gone) => gone.computer === computer))
        continue;
      const isMember = members.some(
        (member) => member.computer === computer && member.key === link?.key,
      );
      if (isMember && link?.state === "reached") {
        tried.delete(computer);
        problems.delete(computer);
        stopWaiting(computer);
        continue;
      }
      const pair = [hub.machine, hub.connection, one.machine, one.connection].join(" ");
      if (joining.has(computer) || tried.get(computer) === pair) continue;
      tried.set(computer, pair);
      void join(computer, addBack.has(computer));
    }
  }

  /** Joins a computer now. `again` brings back one that a person had removed. */
  async function join(computer: string, again = false) {
    if (joining.has(computer)) return;
    joining.add(computer);
    problems.delete(computer);
    stopWaiting(computer);
    publish();
    const { used } = choice.state();
    const problem = await tryToJoin(computer, again);
    joining.delete(computer);
    if (problem && choice.state().used === used) {
      if ("waitMs" in problem) joinLater(computer, problem.waitMs);
      else problems.set(computer, problem);
    }
    look();
  }

  function joinLater(computer: string, ms: number) {
    const timer = setTimeout(() => void join(computer), ms);
    waiting.set(computer, timer);
  }

  async function tryToJoin(
    computer: string,
    again: boolean,
  ): Promise<JoinProblem | { waitMs: number } | undefined> {
    const { used } = choice.state();
    const open = talking();
    const hub = used === null ? undefined : open.get(used);
    const one = open.get(computer);
    if (used === null || !hub || !one) return undefined;
    const made = await ask(one, "hub.key", { hub: used });
    if (!("result" in made)) return made.problem;
    const admission = await ask(hub, "hub.admit", {
      computer,
      name: plain(one.row.name),
      key: made.result.key,
      ...(again && { again }),
    });
    if (!("result" in admission)) return admission.problem;
    const admitted = admission.result;
    if (admitted.state === "removed") return undefined;
    if (admitted.state === "failed") {
      const { message, command, waitMs } = admitted;
      if (waitMs !== undefined) return { waitMs };
      return { message, ...(command !== undefined && { command }) };
    }
    const way = await wayTo(hub);
    if (!way?.hostKeys.length) return noKey;
    const joined = await ask(one, "hub.join", {
      hub: used,
      user: admitted.user,
      addresses: distinct([...way.addresses, ...admitted.addresses], maxComputerAddresses),
      hostKeys: distinct(way.hostKeys, maxHostKeys),
    });
    return "result" in joined ? undefined : joined.problem;
  }

  /**
   * How to reach a computer, with host keys that this app has verified. The server of this computer
   * itself answers over a socket that no other computer reaches, so its own word is enough.
   */
  async function wayTo(one: Talking): Promise<TrustedWay | undefined> {
    if (one.row.kind === "ssh") return trustedWay(one.machine);
    const said = await ask(one, "computers.subscribe", {});
    const own: ListedComputer | null = "result" in said ? said.result.computer : null;
    return own ? { addresses: own.addresses, hostKeys: own.hostKeys } : undefined;
  }

  const ask = <M extends MethodName>(one: Talking, method: M, params: Params<M>) =>
    askOver(one, method, params, method === "hub.admit" ? admitTimeoutMs : undefined);

  async function changeMcp<M extends McpChange>(
    computer: string,
    method: M,
    params: Params<M>,
  ): Promise<McpAnswer<M>> {
    const one = talking().get(computer);
    if (!one) return { message: "It is not connected now. Connect to it, then try again." };
    const reply = await ask(
      one,
      method,
      isSharing(method) ? { ...params, by: ownKept.app() } : params,
    );
    if ("result" in reply) return reply;
    return { message: reply.problem?.message ?? "The connection ended. Look at the list again." };
  }

  function follow(machine: string, server: DesktopServer): () => void {
    const one: Followed = {
      machine,
      server,
      isOld: false,
      hasMcp: false,
      hasReach: false,
      hasDevices: false,
    };
    let isStateSeen = false;
    followed.set(machine, one);

    async function subscribe() {
      const { connection } = one;
      const outcome = await server.request("hub.subscribe", {});
      if (outcome.outcome !== "result" || outcome.connection !== connection) return;
      if (one.connection !== connection || one.state) return;
      one.state = outcome.result;
      look();
    }

    function onState(state: ServerState) {
      const next = state.state === "connected" ? state.connection : undefined;
      if (next === one.connection) return;
      one.connection = next;
      one.state = undefined;
      const knowsHub = state.state === "connected" && state.features.includes(hubFeature);
      one.isOld = next !== undefined && !knowsHub;
      one.hasMcp = state.state === "connected" && state.features.includes(hubMcpFeature);
      one.hasDevices = state.state === "connected" && state.features.includes(hubDevicesFeature);
      one.hasReach = state.state === "connected" && state.features.includes(hubReachFeature);
      if (knowsHub) void subscribe();
      look();
    }

    const stops = [
      server.onStateChange((state) => {
        isStateSeen = true;
        onState(state);
      }),
      server.onEvent((event) => {
        if (event.kind === "invalid") {
          if (one.connection === undefined || one.isOld) return;
          one.state = undefined;
          return void subscribe();
        }
        if (event.name !== "hub.changed" || event.connection !== one.connection) return;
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

  const stops = [choice.subscribe(look), onMachines(look), settings.subscribe(look)];

  return {
    choice,
    devices,
    known,
    nameOf,
    follow,
    picture: () => picture,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    join,

    /** How another computer reaches the one behind a connection, with host keys verified here. */
    async wayTo(machine: string): Promise<TrustedWay | undefined> {
      const one = [...talking().values()].find((other) => other.machine === machine);
      return one && wayTo(one);
    },

    /** Makes the hub take nothing more from a computer. False when it did not hear of it. */
    async remove(computer: NamedComputer): Promise<boolean> {
      const { used } = choice.state();
      const hub = used === null ? undefined : talking().get(used);
      if (hub && !(await devices.leave(computer.computer))) return false;
      return !!hub && "result" in (await ask(hub, "hub.remove", computer));
    },

    changeMcp,

    /** Lets devices reach the computers through the hub that is used here, or ends that for all. */
    letReach(isOn: boolean) {
      askedToReach.clear();
      choice.letReach(isOn);
      if (!isOn) stopReaching(() => true);
      look();
    },

    /** Leaves one computer out of that, or takes it in again. */
    leaveOut(computer: string, isOut: boolean) {
      askedToReach.delete(computer);
      choice.leaveOut(computer, isOut);
      if (isOut) stopReaching((id) => id === computer);
      look();
    },

    /**
     * Makes a computer the hub, in place of an earlier one, or turns the hub off for null. What a
     * person removed from the earlier hub stays away from the next one too.
     */
    async choose(computer: string | null) {
      const { computer: before } = choice.state();
      if (before && before !== computer && !(await devices.leave())) return;
      const open = talking();
      const next = computer === null || computer === before ? undefined : open.get(computer);
      const current = before === null ? undefined : open.get(before)?.state;
      const removed = current?.members
        ? current.removed.filter(({ computer }) => !addBack.has(computer))
        : undefined;
      if (next)
        for (const gone of removed ?? choice.removed())
          if (gone.computer !== computer) await ask(next, "hub.remove", gone);
      if (before !== null && before !== computer) {
        const members = current?.members ?? choice.members();
        choice.leave(before, [
          { computer: before, name: nameOf(before) ?? "The earlier hub" },
          ...(computer === null
            ? members.map(({ computer: id, name }) => ({ computer: id, name }))
            : []),
        ]);
      }
      const joined = new Set(addBack);
      for (const member of current?.members ?? []) joined.add(member.computer);
      forgetTries();
      for (const gone of next?.state.removed ?? [])
        if (joined.has(gone.computer)) addBack.add(gone.computer);
      askedToReach.clear();
      choice.choose(computer);
      look();
    },

    close() {
      for (const stop of stops) stop();
      forgetTries();
      devices.close();
      choice.close();
    },
  };
}

export type HubComputers = ReturnType<typeof createHubComputers>;
