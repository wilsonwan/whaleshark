import type { Entity, RequestMethodName, Params, SessionEntity } from "@whaleshark/protocol";
import { vi } from "vite-plus/test";
import type {
  DesktopServer,
  RequestOptions,
  RequestOutcome,
  ServerEventMessage,
  ServerState,
  MachineState,
  ServerData,
} from "../desktop/server";
import { createServerSource } from "../sessions/server-source";
import { fakeTurn, timersAreFake } from "./fake-turn";

export const socket = "~/.whaleshark/server.sock";

export const onLocal = { socket, machine: "local" } as const;

export function connectedState(
  connection: number,
  version = "0.0.0",
  features: string[] = [],
  machineId = "local",
): MachineState {
  return {
    state: "connected",
    connection,
    server: { name: "whaleshark-server", version },
    protocol: 1,
    features,
    socket,
    machine: machineId,
  };
}

export function machine(name: string, seq: number, id = "machine-1"): Entity {
  return { kind: "machine", id, seq, data: { name } };
}

export const result = (value: object, connection = 1) =>
  ({ outcome: "result", connection, result: value }) as never as RequestOutcome<never>;

export function sessionEntity(id: string, seq: number, data: object = {}): SessionEntity {
  return {
    kind: "session",
    id,
    seq,
    data: {
      project: "p1",
      agent: "fake",
      title: `Title ${id}`,
      state: "idle",
      created: 1,
      lastActivity: Date.now(),
      ...data,
    },
  } as SessionEntity;
}

export const archivedEntity = (id: string, seq: number, at: number, data: object = {}) =>
  sessionEntity(id, seq, { state: "done", archivedAt: at, ...data });

interface PendingRequest {
  method: RequestMethodName;
  params: unknown;
  options?: RequestOptions;
  resolve: (outcome: RequestOutcome) => void;
}

export function fakeServer(
  initial: ServerState = { state: "connecting", ...onLocal },
  controlClones = false,
) {
  let state = initial;
  const stateListeners = new Set<(state: ServerState) => void>();
  const frames = new Set<(event: ServerData | { kind: "invalid" }) => void>();
  const eventListeners = new Set<(event: ServerEventMessage) => void>();
  const requests: PendingRequest[] = [];
  const retry = vi.fn();
  const sendData = vi.fn<NonNullable<DesktopServer["sendData"]>>();
  const upload = vi.fn<DesktopServer["upload"]>();
  const server: DesktopServer = {
    upload,
    sendData,
    getState: async () => state,
    request: <M extends RequestMethodName>(
      method: M,
      params: Params<M>,
      options?: RequestOptions,
    ) =>
      new Promise<RequestOutcome<M>>((resolve) => {
        if (!controlClones && method === "clones.subscribe" && state.state === "connected") {
          resolve(result({ clones: [] }, state.connection));
          return;
        }
        requests.push({
          method,
          params,
          ...(options === undefined ? {} : { options }),
          resolve: resolve as (outcome: RequestOutcome) => void,
        });
      }),
    retry: () => retry(),
    onStateChange: (listener) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    onData: (listener) => {
      frames.add(listener);
      return () => frames.delete(listener);
    },
    onEvent: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
  };
  return {
    server,
    upload,
    sendData,
    requests,
    retry,
    setState(next: ServerState) {
      state = next;
      for (const listener of stateListeners) listener(next);
    },
    frame(data: ServerData | { kind: "invalid" }) {
      for (const listener of frames) listener(data);
    },
    emit(event: ServerEventMessage) {
      for (const listener of eventListeners) listener(event);
    },
    changed(
      connection: number,
      epoch: string,
      previous: number,
      seq: number,
      entities: Entity[] = [],
    ) {
      this.emit({
        kind: "event",
        connection,
        name: "directory.changed",
        data: { epoch, previous, seq, entities },
      });
    },
    /** Replies to the oldest request still waiting. */
    reply(outcome: RequestOutcome) {
      const request = requests.shift();
      if (!request) throw new Error("No request is waiting");
      request.resolve(outcome);
    },
    /** Replies to the oldest request still waiting for the method. */
    replyTo<M extends RequestMethodName>(method: M, outcome: RequestOutcome<M>) {
      const index = requests.findIndex((request) => request.method === method);
      if (index === -1) throw new Error(`No ${method} request is waiting`);
      const [request] = requests.splice(index, 1);
      request!.resolve(outcome as RequestOutcome);
    },
    /** The methods of the requests still waiting, oldest first. */
    waiting() {
      return requests.map((request) => request.method);
    },
    subscribed(
      connection: number,
      result: { epoch: string; seq: number; reset: boolean; entities: Entity[] },
    ) {
      this.replyTo("directory.subscribe", { outcome: "result", connection, result });
    },
  };
}

export type FakeServer = ReturnType<typeof fakeServer>;

/** Lets the replies and events given so far reach the source. */
export const flush = () =>
  timersAreFake() ? fakeTurn() : new Promise<void>((resolve) => setTimeout(resolve, 0));

export const agent = (id: string, name: string) => ({
  id,
  name,
  state: "ready",
  version: null,
  message: null,
});

export const sourceOf = (fake: FakeServer) => createServerSource(fake.server);

/** The app's server source on connection 1, after its first agents and directory. */
export async function liveSource({
  entities = [] as Entity[],
  agents = [agent("fake", "Fake agent")],
  seq = 1,
} = {}) {
  const fake = fakeServer(connectedState(1));
  const source = createServerSource(fake.server);
  await flush();
  fake.replyTo("agents.list", result({ agents }));
  await flush();
  fake.subscribed(1, {
    epoch: "e1",
    seq,
    reset: true,
    entities: [machine("forge", 1), ...entities],
  });
  await flush();
  return { fake, source };
}

/** Connects again to a server that started over, whose directory is a reset. */
export async function restart(
  fake: FakeServer,
  entities: Entity[] = [],
  epoch = "e2",
  connection = 2,
) {
  fake.setState(connectedState(connection));
  fake.subscribed(connection, {
    epoch,
    seq: 1,
    reset: true,
    entities: [machine("forge", 1), ...entities],
  });
  await flush();
}
