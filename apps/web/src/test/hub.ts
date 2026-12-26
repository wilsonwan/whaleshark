import {
  computerLinksFeature,
  computersMethods,
  hubFeature,
  hubReachFeature,
  otherComputersFeature,
  savedSettingsFeature,
  type ComputerLinks,
  type HubMember,
  type HubState,
  type RequestMethodName,
  type Params,
} from "@whaleshark/protocol";
import type { DesktopServer, ServerEventMessage, ServerState } from "../desktop";
import { createHubChoice, createHubComputers, createLinkedComputers } from "../hub";
import type { HubWay, MachineSummary, TrustedWay } from "../machines";
import { createKept, type Kept } from "../saved-settings";
import { localSummary, sshSummary } from "./machines";
import { connectedState } from "./server";

export const idOf = (index: number) => `${index}f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10`;
const linkKeyOf = (index: number, count: number) =>
  `${"B".repeat(38)}${index}${String(count).padStart(3, "0")}A=`;
const keyOf = (index: number) => `ssh-ed25519 ${"A".repeat(67)}${index}`;
export const wayTo = (index: number): TrustedWay => ({
  addresses: [{ address: `192.0.2.${index}`, port: 22 }],
  hostKeys: [{ type: "ssh-ed25519", encoded: `PINNED${index}` }],
});

export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

export const hubFeatures = [
  hubFeature,
  hubReachFeature,
  otherComputersFeature,
  savedSettingsFeature,
  computerLinksFeature,
];

export type Computer = ReturnType<typeof testComputer>;

/** A computer whose server keeps a hub's members as the real one does. */
export function testComputer(index: number, name: string, isLocal = false) {
  const id = idOf(index);
  const connection = isLocal ? "local" : `00000000000${index}`;
  const states = new Set<(state: ServerState) => void>();
  const events = new Set<(event: ServerEventMessage) => void>();
  const asked: { method: RequestMethodName; params: unknown }[] = [];
  let count = 1;
  let state: ServerState = connectedState(1, "1.0.0", hubFeatures, connection);
  let hub: HubState = { hub: null, stays: "on", removed: [] };
  let links: ComputerLinks = {
    hub: null,
    uses: false,
    takes: false,
    shares: false,
    turn: "normal",
    atOnce: { bySize: 4 },
    to: [],
    from: [],
    out: [],
  };
  let keys = 0;
  const without = <T extends { computer: string }>(list: readonly T[], computer: string) =>
    list.filter((one) => one.computer !== computer);
  const answers: Partial<Record<RequestMethodName, (params: never) => object>> = {
    "hub.subscribe": () => hub,
    "hub.key": () => ({ key: keyOf(index) }),
    "hub.admit": ({ computer, name: given, key, again }: Params<"hub.admit">) => {
      if (!again && hub.removed.some((gone) => gone.computer === computer))
        return { state: "removed" };
      const member: HubMember = { computer, name: given, key, addedAt: 1, lastAt: null };
      tell({
        removed: hub.removed.filter((gone) => gone.computer !== computer),
        members: [...(hub.members ?? []).filter((one) => one.computer !== computer), member],
      });
      return { state: "admitted", user: "ada", addresses: [{ address: "hub.example", port: 22 }] };
    },
    "hub.join": () => {
      tell({ link: { key: keyOf(index), state: "reached" } });
      return {};
    },
    "hub.remove": (gone: Params<"hub.remove">) => {
      tell({
        removed: [...hub.removed, gone],
        ...(hub.members && {
          members: hub.members.filter(({ computer }) => computer !== gone.computer),
        }),
      });
      return {};
    },
    "hub.reach": ({ on }: Params<"hub.reach">) => {
      if (hub.hub === id) tell({ reach: { on, computers: hub.reach?.computers ?? [] } });
      else tell({ reachHere: { on, state: on ? "open" : "off" } });
      return {};
    },
    "computerLinks.subscribe": () => links,
    "computerLinks.switch": ({
      uses,
      takes,
      shares,
      turn,
      atOnce,
      most,
    }: Params<"computerLinks.switch">) => {
      tellLinks({
        ...(uses !== undefined && { uses }),
        ...(takes !== undefined && { takes }),
        ...(shares !== undefined && { shares }),
        ...(turn !== undefined && { turn }),
        ...(atOnce !== undefined && {
          atOnce: { ...(atOnce !== null && { chosen: atOnce }), bySize: 4 },
        }),
        ...(most !== undefined && { most: most ?? undefined }),
        ...(uses === false && { to: [] }),
        ...(takes === false && { from: [] }),
      });
      return {};
    },
    "computerLinks.key": ({ computer }: Params<"computerLinks.key">) => {
      const known = links.to.find((to) => to.computer === computer);
      if (known) return { key: known.key };
      const key = linkKeyOf(index, ++keys);
      tellLinks({ to: [...links.to, { computer, name: "Computer", key, state: "new" }] });
      return { key };
    },
    "computerLinks.admit": ({ computer, name: given, key }: Params<"computerLinks.admit">) => {
      const others = without(links.from, computer);
      tellLinks({ from: [...others, { computer, name: given, key, lastAt: null }] });
      return { state: "admitted", user: "ada", addresses: [{ address: "told.example", port: 22 }] };
    },
    "computerLinks.join": ({ computer, name: given }: Params<"computerLinks.join">) => {
      tellLinks({
        to: links.to.map((to) =>
          to.computer === computer ? { ...to, name: given, state: "open" } : to,
        ),
      });
      return {};
    },
    "computerLinks.end": ({ computer, out }: Params<"computerLinks.end">) => {
      tellLinks({
        to: without(links.to, computer),
        from: without(links.from, computer),
        ...(out && { out: [computer, ...links.out.filter((one) => one !== computer)] }),
      });
      return {};
    },
    "computerLinks.allow": ({ computer }: Params<"computerLinks.allow">) => {
      tellLinks({ out: links.out.filter((one) => one !== computer) });
      return {};
    },
    "savedSettings.subscribe": () => ({ settings: [] }),
    "savedSettings.put": () => ({ refused: [] }),
    "computers.subscribe": () =>
      ({
        computer: { id, name, user: "ada", ...wayTo(index) },
      }) satisfies ReturnType<(typeof computersMethods)["computers.subscribe"]["result"]["parse"]>,
  };

  const connected = () => (state.state === "connected" ? state.connection : undefined);
  function tell(change: Partial<HubState>) {
    hub = { ...hub, ...change };
    const on = connected();
    if (on !== undefined)
      for (const listener of events)
        listener({ kind: "event", connection: on, name: "hub.changed", data: hub });
  }
  function tellLinks(change: Partial<ComputerLinks>) {
    links = { ...links, ...change };
    const on = connected();
    if (on !== undefined)
      for (const listener of events)
        listener({ kind: "event", connection: on, name: "computerLinks.changed", data: links });
  }
  function setState(next: ServerState) {
    state = next;
    for (const listener of states) listener(next);
  }

  const server: DesktopServer = {
    getState: async () => state,
    async request(method, params) {
      const on = connected();
      if (on === undefined) return { outcome: "failure", reason: "not_connected" };
      asked.push({ method, params });
      const answer = answers[method];
      if (!answer) return { outcome: "error", code: "internal", message: `No ${method}` };
      return {
        outcome: "result",
        connection: on,
        result: (await Promise.resolve(answer(params as never))) as never,
      };
    },
    upload: async () => ({ outcome: "failure", reason: "not_connected" }),
    retry() {},
    onStateChange(listener) {
      states.add(listener);
      return () => states.delete(listener);
    },
    onEvent(listener) {
      events.add(listener);
      return () => events.delete(listener);
    },
  };

  return {
    id,
    name,
    connection,
    server,
    answers,
    tell,
    tellLinks,
    hub: () => hub,
    links: () => links,
    /** Every request about links that changes something, in order. */
    linkRequests: () =>
      asked.filter(
        ({ method }) => method.startsWith("computerLinks.") && method !== "computerLinks.subscribe",
      ),
    of: (method: RequestMethodName) =>
      asked.filter((one) => one.method === method).map(({ params }) => params),
    summary: (): MachineSummary =>
      isLocal
        ? localSummary(undefined, { name, serverId: id })
        : sshSummary(connection, name, state, { serverId: id }),
    emit(event: Omit<ServerEventMessage, "connection" | "kind">) {
      const on = connected();
      if (on === undefined) return;
      for (const listener of events)
        listener({ ...event, kind: "event", connection: on } as ServerEventMessage);
    },
    connect: (announced: string[] = hubFeatures) =>
      setState(connectedState(++count, "1.0.0", announced, connection)),
    connectThroughHub: () =>
      setState({
        ...connectedState(++count, "1.0.0", hubFeatures, connection),
        throughHub: true,
      } as ServerState),
    disconnect: () => setState({ state: "connecting", socket: "", machine: connection }),
    /** What its server does when it hears of the setting. */
    hears(chosen: string | null) {
      if (hub.hub === chosen) return;
      const { stays, removed, closed } = hub;
      hub = { hub: chosen, stays, removed, ...(closed !== undefined && { closed }) };
      tellLinks({ hub: chosen, uses: false, takes: false, to: [], from: [], out: [] });
      if (chosen === id) tell({ members: [], reach: { on: false, computers: [] } });
      else
        tell(
          chosen === null ? {} : { link: { state: "new" }, reachHere: { on: false, state: "off" } },
        );
    },
  };
}

/** An app that is connected to computers which share its settings. */
export function testHub(names: readonly string[], { isLocal = false } = {}) {
  const storage = memoryStorage();
  const kept: Kept = createKept(() => storage);
  const computers = names.map((name, index) => testComputer(index + 1, name, isLocal && !index));
  kept.onChange(() => {
    const chosen = (kept.get("hub.computer")?.value ?? null) as string | null;
    for (const one of computers) one.hears(chosen);
  });
  const trusted = new Map(computers.map(({ connection }, index) => [connection, wayTo(index + 1)]));
  const settings = { isSame: true, look: () => {} };
  const ways: (HubWay | null)[] = [];
  const appWith = (own: Storage) => {
    const hub = createHubComputers({
      choice: createHubChoice(kept, () => own),
      machines: () => computers.map((one) => one.summary()),
      onMachines: () => () => {},
      trustedWay: async (connection) => trusted.get(connection),
      others: () => [],
      settings: {
        isSame: () => settings.isSame,
        subscribe: (listener) => {
          settings.look = listener;
          return () => {};
        },
      },
      setHubWay: (way) => ways.push(way),
    });
    const linked = createLinkedComputers({
      hub,
      machines: () => computers.map((one) => one.summary()),
      storage: () => own,
    });
    const stops = computers.flatMap((one) => [
      hub.follow(one.connection, one.server),
      linked.follow(one.connection, one.server),
    ]);
    const quit = () => {
      linked.close();
      hub.close();
      for (const stop of stops) stop();
    };
    return { hub, linked, quit };
  };
  const { hub, linked, quit } = appWith(storage);
  const app = () => appWith(storage).hub;
  return { app, appWith, quit, storage, hub, linked, kept, computers, trusted, settings, ways };
}
