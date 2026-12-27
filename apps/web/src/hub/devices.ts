import type { HubState, ListedComputer, Params, Result } from "@whaleshark/protocol";
import type { DesktopServer } from "../desktop";
import type { DesktopMachines } from "../machines";
import { ownKept } from "../saved-settings";
import { askOver } from "./ask";

type Snapshot = Result<"hub.devices">;
type Approval = Omit<Params<"hub.approveDevice">, "by">;

interface Open {
  server: DesktopServer;
  connection: number;
  state: HubState;
  hasDevices: boolean;
}

type Choice = { affected: Snapshot["affected"]; keep: string[] };

interface Preview {
  computer: string;
  affected: Snapshot["affected"];
  answer: (keep?: string[]) => void;
}

export function createHubDevices(
  desktop: Pick<DesktopMachines, "device"> | undefined,
  discover: (computers: ListedComputer[]) => void,
  connected: () => Map<string, Open>,
) {
  const listeners = new Set<() => void>();
  const highest = new Map<string, number>();
  let hub: string | undefined;
  let open = new Map<string, Open>();
  let states = new Map<string, Snapshot>();
  let key: string | undefined;
  let problem: string | undefined;
  let preview: Preview | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let closed = false;
  let busy = false;
  let picture = draw();

  function draw() {
    return { hub, states, key, preview, problem, busy };
  }

  function publish() {
    picture = draw();
    for (const listener of listeners) listener();
  }

  async function read(id: string, one: Open, turn: number) {
    const reply = await askOver(one, "hub.devices", {});
    if (turn !== generation || !hub) return;
    if (!("result" in reply)) {
      if (id === hub) discover([]);
      return;
    }
    const { list } = reply.result;
    if (id === hub) {
      if (!list || list.hub !== hub || list.seq < (highest.get(hub) ?? 0)) return;
      highest.set(hub, list.seq);
      key ??= (await desktop?.device?.())?.key;
      if (turn !== generation) return;
    }
    states = new Map(states).set(id, reply.result);
    publish();
    if (id !== hub) return;
    if (!list?.devices.some((device) => device.key === key)) return discover([]);
    const found = await askOver(one, "hub.deviceComputers", {});
    if (turn === generation) discover("result" in found ? found.result.computers : []);
  }

  async function refresh() {
    clearTimeout(timer);
    const turn = ++generation;
    if (!hub || closed) return;
    const watching = [...open].filter(([id]) => id === hub || listeners.size > 0);
    await Promise.all(watching.map(([id, one]) => read(id, one, turn)));
    if (turn === generation) timer = setTimeout(() => void refresh(), 3000);
  }

  function follow(used: string | null, connections: Map<string, Open>) {
    if (closed) return;
    const source = used && connections.get(used);
    const next = source && source.hasDevices && source.state.hub === used ? used : undefined;
    const places = new Map<string, Open>();
    if (next && source) {
      places.set(next, source);
      for (const { computer, key: memberKey } of source.state.members ?? []) {
        const one = connections.get(computer);
        if (one?.hasDevices && one.state.hub === next && one.state.link?.key === memberKey)
          places.set(computer, one);
      }
    }
    const same = (id: string, one: Open) => {
      const before = open.get(id);
      return before?.server === one.server && before.connection === one.connection;
    };
    if (
      next === hub &&
      places.size === open.size &&
      [...places].every(([id, one]) => same(id, one))
    )
      return;
    if (next !== hub || (next && source && !same(next, source))) {
      states = new Map();
      problem = undefined;
      discover([]);
    } else
      states = new Map(
        [...states].filter(([id]) => {
          const one = places.get(id);
          return one && same(id, one);
        }),
      );
    preview?.answer();
    hub = next;
    open = places;
    publish();
    void refresh();
  }

  async function run(action: () => Promise<boolean>) {
    if (busy || closed) return false;
    busy = true;
    problem = undefined;
    publish();
    try {
      return await action();
    } finally {
      busy = false;
      publish();
      void refresh();
    }
  }

  async function chooseKeep(computer: string, affected: Snapshot["affected"]) {
    const keep = await new Promise<string[] | undefined>((resolve) => {
      preview = { computer, affected, answer: resolve };
      publish();
    });
    preview = undefined;
    publish();
    return keep;
  }

  async function change(computer: string, on: boolean, review = false, choice?: Choice) {
    const current = () => (review ? connected().get(computer) : open.get(computer));
    const one = current();
    const used = review ? one?.state.hub : hub;
    if (!one?.hasDevices || !used) return false;
    const valid = () => {
      const now = current();
      return (
        !closed &&
        now?.server === one.server &&
        now.connection === one.connection &&
        now.state.hub === used
      );
    };
    let keep: string[] | undefined;
    while (valid()) {
      const reply = await askOver(one, "hub.switchDevices", {
        hub: used,
        on,
        ...(keep && { keep }),
      });
      if (!valid()) return false;
      if (!("result" in reply)) {
        problem = reply.problem?.message ?? "The connection ended. Check the switch.";
        return false;
      }
      if (reply.result.done) return true;
      if (choice) {
        if (
          keep ||
          reply.result.affected.some((line) => !choice.affected.some((one) => one.key === line.key))
        ) {
          problem = "The devices changed. Try again.";
          return false;
        }
        keep = choice.keep;
        continue;
      }
      key ??= (await desktop?.device?.())?.key;
      if (!valid()) return false;
      keep = await chooseKeep(computer, reply.result.affected);
      if (!keep) return false;
    }
    return false;
  }

  return {
    picture: () => picture,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1 && hub) void refresh();
      return () => {
        listeners.delete(listener);
      };
    },
    follow,
    review: (id: string) => run(() => change(id, false, true)),
    switchOn: (id: string, on: boolean) => run(() => change(id, on)),
    async leave(id?: string) {
      if (!hub || (id && !open.has(id))) return true;
      if (id) return run(() => change(id, false));
      const before = open;
      return run(async () => {
        const choices = new Map<string, Choice>();
        key ??= (await desktop?.device?.())?.key;
        for (const [computer, one] of [...before].reverse()) {
          if (open !== before || closed) return false;
          const reply = await askOver(one, "hub.devices", {});
          if (open !== before || closed) return false;
          if (!("result" in reply)) {
            problem = reply.problem?.message ?? "The connection ended. Try again.";
            return false;
          }
          const { affected } = reply.result;
          const keep = affected.length ? await chooseKeep(computer, affected) : [];
          if (!keep) return false;
          choices.set(computer, { affected, keep });
        }
        for (const [computer, choice] of choices)
          if (open !== before || !(await change(computer, false, false, choice))) return false;
        return true;
      });
    },
    decide: (used: string, device: Approval, remove: boolean) =>
      run(async () => {
        const one = open.get(used);
        if (!one || hub !== used) return false;
        const reply = remove
          ? await askOver(one, "hub.removeDevice", { key: device.key })
          : await askOver(one, "hub.approveDevice", { ...device, by: ownKept.app() });
        if (hub !== used || open.get(used) !== one) return false;
        if (!("result" in reply)) {
          problem =
            reply.problem?.message ?? "The connection ended. Check the list on another device.";
          return false;
        }
        highest.set(used, Math.max(highest.get(used) ?? 0, reply.result.seq));
        if (remove && device.key === key) discover([]);
        if ("keyElsewhere" in reply.result && reply.result.keyElsewhere)
          problem = "Remove the handwritten key on the hub too.";
        return true;
      }),
    close() {
      closed = true;
      generation++;
      clearTimeout(timer);
      preview?.answer();
    },
  };
}
