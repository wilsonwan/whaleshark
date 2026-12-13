import type { Clone, Params } from "@whaleshark/protocol";
import type { DesktopServer, RequestOutcome } from "../desktop/server";
import { checkClone, cloneStore, unknownClone, type CloneInput } from "./clones";
import { appFailures, failed, ok, type Failure, type Outcome } from "./project-actions";

function failure(reply: Exclude<RequestOutcome, { outcome: "result" }>): Failure {
  return reply.outcome === "error"
    ? { message: reply.message, code: reply.code }
    : { message: appFailures[reply.reason] };
}

export function serverClones(ask: DesktopServer["request"], live: () => boolean) {
  let connection: number | undefined;
  let generation = 0;
  let subscribing = false;
  let pending: Clone[] | undefined;
  const lost = new Set<() => void>();
  const store = cloneStore(async (clone) => {
    const reply = await write("clones.cancel", { clone });
    return reply.outcome === "result" ? ok(undefined) : { ok: false, failure: failure(reply) };
  });

  function disconnect(switched = false) {
    generation++;
    connection = undefined;
    subscribing = false;
    pending = undefined;
    for (const lose of lost) lose();
    lost.clear();
    store.reset(switched);
  }

  async function subscribe() {
    if (connection === undefined || subscribing || store.actions.getClones().current) return;
    const sent = generation;
    subscribing = true;
    const reply = await ask("clones.subscribe", {});
    if (sent !== generation) return;
    subscribing = false;
    const latest = pending;
    pending = undefined;
    if (reply.outcome !== "result") store.fail(failure(reply));
    else if (reply.connection !== connection) store.fail({ message: appFailures.connection_lost });
    else store.replace(latest ?? reply.result.clones);
  }

  async function write<M extends "projects.clone" | "clones.cancel">(
    method: M,
    params: Params<M>,
  ): Promise<RequestOutcome<M>> {
    const sent = generation;
    let lose!: () => void;
    const loss = new Promise<RequestOutcome<M>>((resolve) => {
      lose = () => resolve({ outcome: "failure", reason: "connection_lost" });
      lost.add(lose);
    });
    const reply = await Promise.race([ask(method, params), loss]);
    lost.delete(lose);
    if (sent !== generation || (reply.outcome === "result" && reply.connection !== connection))
      return { outcome: "failure", reason: "connection_lost" };
    if (reply.outcome === "error" && reply.code === "unknown_method") store.fail(failure(reply));
    return reply;
  }

  return {
    actions: {
      ...store.actions,
      retryClones() {
        if (store.actions.getClones().failure?.code !== "unknown_method") void subscribe();
      },
      async startClone(values: CloneInput): Promise<Outcome<string>> {
        if (!live() || !store.actions.getClones().current) return failed(appFailures.not_connected);
        const checked = checkClone(values);
        if (!checked.input)
          return failed(
            checked.urlError ?? checked.nameError ?? checked.parentError!,
            checked.urlError ? "invalid_url" : "invalid_params",
          );
        const reply = await write("projects.clone", checked.input);
        if (reply.outcome === "failure") return failed(unknownClone);
        return reply.outcome === "result"
          ? ok(reply.result.clone)
          : { ok: false, failure: failure(reply) };
      },
    },
    connect(on: number) {
      if (connection === on) return;
      disconnect();
      connection = on;
      void subscribe();
    },
    disconnect,
    changed(clones: Clone[]) {
      if (subscribing) pending = clones;
      else if (store.actions.getClones().current) store.replace(clones);
    },
    close() {
      disconnect(true);
      store.close();
    },
  };
}
