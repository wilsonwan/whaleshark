import {
  missionLibraryFeature,
  missionsFeature,
  type Entity,
  type Result,
} from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop";
import type { ConnectionStatus, SessionSource } from "../sessions";
import { createMissions, type MissionMethod } from "../sessions/mission-store";
import { isLibraryMethod, MockLibrary, type MockFile } from "../sessions/mock-library";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import { missionId } from "./missions";
import { connectedState } from "./server";

type Uploaded = Outcome<{ id: string }>;

/** A server that keeps files for one project, whose uploads the test ends and whose line it cuts. */
export function serverWithFiles(
  files: readonly MockFile[] = [],
  features = [missionsFeature, missionLibraryFeature],
) {
  const stored = new Map<string, Uint8Array<ArrayBuffer>>();
  const library = new MockLibrary(files, (id) => stored.get(id));
  const uploads: { name: string; end: (outcome?: Uploaded) => Promise<void> }[] = [];
  const calls: { method: MissionMethod; params: unknown }[] = [];
  const listeners = new Set<() => void>();
  let connection = 1;
  let isConnected = true;
  let running = 0;
  let seq = 0;
  /** Set to hold back the answers. Each call lets one go. */
  const held: (() => void)[] = [];
  const server = { holds: false, mostUploads: 0 };

  const status = (): ConnectionStatus => ({
    source: "server",
    live: isConnected,
    machine: null,
    tooOld: false,
    state: isConnected
      ? connectedState(connection, "0.0.0", features)
      : ({ state: "disconnected", machine: "local", reason: "closed" } as never),
  });

  const store = createMissions(async (method, params) => {
    const from = connection;
    calls.push({ method, params });
    if (!isLibraryMethod(method)) throw new Error(`Not answered: ${method}`);
    const reply = library.answer(method, params as never);
    if ("code" in reply && "message" in reply)
      return { outcome: "error", machine: "local", ...reply } as RequestOutcome<typeof method>;
    publish();
    if (server.holds) await new Promise<void>((go) => held.push(go));
    if (!isConnected || from !== connection)
      return { outcome: "failure", machine: "local", reason: "connection_lost" };
    return { outcome: "result", machine: "local", connection, result: reply as Result<never> };
  });

  function publish() {
    const data = { title: "Café", updatedAt: 1, library: library.state() };
    store.apply([{ kind: "mission", id: missionId, seq: ++seq, data } as unknown as Entity]);
  }

  const upload: SessionSource["upload"] = async (name, bytes) => {
    server.mostUploads = Math.max(server.mostUploads, ++running);
    const id = `upload-${uploads.length}`;
    const content =
      "size" in bytes ? new Uint8Array(await bytes.arrayBuffer()) : Uint8Array.from(bytes);
    const outcome = await new Promise<Uploaded>((resolve) => {
      uploads.push({
        name,
        end: async (given = ok({ id })) => {
          if (given.ok) stored.set(given.value.id, content);
          resolve(given);
          await settle();
        },
      });
    });
    running--;
    return outcome as Awaited<ReturnType<SessionSource["upload"]>>;
  };

  const source = {
    upload,
    getConnection: status,
    subscribeConnection: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as SessionSource;

  store.sync(status());
  publish();

  const connect = async (is: boolean) => {
    isConnected = is;
    if (is) connection++;
    store.sync(status());
    for (const listener of listeners) listener();
    await settle();
  };
  return Object.assign(server, {
    store,
    source,
    library,
    uploads,
    calls,
    stored,
    publish,
    lost: failed<{ id: string }>(appFailures.connection_lost),
    connect,
    release: async () => {
      held.shift()?.();
      await settle();
    },
    /** The paths that the project shows. */
    paths: () => library.shown.map(({ path }) => path).sort(),
    count: (method: MissionMethod) => calls.filter((call) => call.method === method).length,
  });
}

/** Lets everything run that does not wait for the test. */
export async function settle() {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
}
