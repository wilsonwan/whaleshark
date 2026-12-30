import { phoneSignOutFeature } from "@whaleshark/protocol";
import type {
  MethodName,
  PairedPhone,
  PairingChange,
  PairingCode,
  PairingRefusal,
  Params,
  PhoneByHand,
  PhoneList,
  Result,
} from "@whaleshark/protocol";
import type { DesktopPhones, DoorAgreement } from "../desktop";
import type { DesktopServer, ServerEventMessage, ServerState } from "../desktop/server";
import type { Reached } from "../machines/interface";
import { ownKept } from "../saved-settings";
import { appFailures, failed, ok, type Outcome } from "../sessions";
import { mayBeLegacyCaller } from "./phone-rows";

export const phonesFeature = "phones";
/** The server scans its own host keys and asks its SSH server before it answers. */
const pairTimeoutMs = 60_000;

export type PhonesStatus =
  | { status: "unavailable"; reason: "not-connected" | "old-server" | "reading" }
  | { status: "failed"; message: string }
  | {
      status: "available";
      phones: readonly PairedPhone[];
      currentId?: string | null;
      legacyKey?: string | null;
      canSignOut: boolean;
      /** Empty from an earlier server, which does not know them. */
      byHand: readonly PhoneByHand[];
    };

/** Where a pairing is. All but `making`, `code`, `asked` and `let-in` are its end. */
export type PairingStep =
  | { step: "making" }
  | { step: "code"; code: PairingCode; note?: string }
  | { step: "unavailable"; refusal: Omit<PairingRefusal, "state"> }
  | { step: "asked"; name: string; number: string }
  | { step: "let-in" | "refused"; name: string }
  | { step: "connected"; name: string }
  | { step: "failed"; message: string }
  | { step: "already" }
  | { step: "expired" | "left" | "lost" };

export interface Pairing {
  step(this: void): PairingStep;
  subscribe(this: void, listener: () => void): () => void;
  answer(letIn: boolean): Promise<void>;
  /** Ends the code on the server, unless it already ended. */
  close(): void;
}

export interface PairingWay {
  /** The SSH server's. The server finds it when missing. */
  port?: number;
  /** Through this Windows computer. */
  door?: { phones: Pick<DesktopPhones, "prepare" | "done">; agreement: DoorAgreement };
}

export interface PhonesSource {
  /** Shows sample data, with no server behind it. */
  sample: boolean;
  status(this: void): PhonesStatus;
  subscribe(this: void, listener: () => void): () => void;
  pair(way?: PairingWay): Pairing;
  remove(id: string): Promise<Outcome<Result<"phones.remove">>>;
  signOutOthers(): Promise<Outcome<Result<"phones.signOutOthers">>>;
  close(): void;
}

const running: ReadonlySet<PairingStep["step"]> = new Set(["making", "code", "asked", "let-in"]);

function store<T>(first: T) {
  let value = first;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const signOutUpdate = "Update the server to sign out other devices.";

function stepOf(change: PairingChange): PairingStep {
  const { state, ...rest } = change;
  return { step: state, ...rest } as PairingStep;
}

/** `reached` says where this app reaches the server's computer over SSH, if it does. */
export function createPhonesSource(
  server: DesktopServer,
  reached: () => Promise<Reached | undefined> = async () => undefined,
  ownKey?: () => Promise<string | undefined>,
): PhonesSource {
  const status = store<PhonesStatus>({ status: "unavailable", reason: "not-connected" });
  const pairings = new Set<{
    connection: number;
    lost: () => void;
    changed: (pairing: number, change: PairingChange) => void;
  }>();
  let connection: number | undefined;
  let clockAhead = 0;
  let canSignOut = false;
  let legacyKey: Promise<string | undefined> | undefined;
  let subscription = 0;
  let seen = false;

  async function request<M extends MethodName>(
    method: M,
    params: Params<M>,
    timeoutMs?: number,
  ): Promise<Outcome<Result<M>>> {
    const on = connection;
    if (on === undefined) return failed(appFailures.not_connected);
    const reply = await server
      .request(method, params, { connection: on, timeoutMs })
      .catch(() => undefined);
    if (!reply || connection !== on) return failed(appFailures.connection_lost);
    if (reply.outcome === "error") return failed(reply.message, reply.code);
    if (reply.outcome === "failure") return failed(appFailures[reply.reason], reply.reason);
    return reply.connection === on ? ok(reply.result) : failed(appFailures.connection_lost);
  }

  async function show({ phones, byHand = [], currentId }: PhoneList) {
    const asked = ++subscription;
    let key: string | null | undefined;
    if (currentId === undefined && ownKey) {
      if (phones.some((phone) => phone.key)) {
        legacyKey ??= ownKey().catch(() => undefined);
        key = (await legacyKey) ?? null;
      } else key = null;
    }
    if (asked !== subscription) return;
    const local = (time: number | null) => (time === null ? null : time - clockAhead);
    status.set({
      status: "available",
      phones: clockAhead
        ? phones.map((item) => ({
            ...item,
            addedAt: local(item.addedAt),
            lastConnectedAt: local(item.lastConnectedAt),
          }))
        : phones,
      byHand,
      currentId,
      canSignOut,
      legacyKey: key,
    });
  }

  function read() {
    const asked = ++subscription;
    void request("phones.subscribe", {}).then((reply) => {
      if (asked !== subscription) return;
      if (reply.ok) void show(reply.value);
      else status.set({ status: "failed", message: reply.failure.message });
    });
  }

  function applyState(next: ServerState) {
    const on = next.state === "connected" ? next.connection : undefined;
    if (on !== undefined && on === connection) return;
    connection = on;
    clockAhead = next.state === "connected" ? (next.clockAhead ?? 0) : 0;
    legacyKey = undefined;
    canSignOut = next.state === "connected" && next.features.includes(phoneSignOutFeature);
    subscription++;
    for (const pairing of pairings) if (pairing.connection !== on) pairing.lost();
    if (next.state !== "connected")
      return status.set({ status: "unavailable", reason: "not-connected" });
    if (!next.features.includes(phonesFeature))
      return status.set({ status: "unavailable", reason: "old-server" });
    status.set({ status: "unavailable", reason: "reading" });
    read();
  }

  function onEvent(event: ServerEventMessage) {
    if (event.kind === "invalid") {
      if (status.get().status === "available") read();
      return;
    }
    if (event.connection !== connection) return;
    if (event.name === "phones.changed") void show(event.data);
    else if (event.name === "phones.pairing")
      for (const pairing of pairings) pairing.changed(event.data.pairing, event.data.change);
  }

  const stopStates = server.onStateChange((next) => {
    seen = true;
    applyState(next);
  });
  const stopEvents = server.onEvent(onEvent);
  void server.getState().then((first) => {
    if (!seen) applyState(first);
  });

  function pair({ port, door }: PairingWay = {}): Pairing {
    const step = store<PairingStep>({ step: "making" });
    let number: number | undefined;
    let closed = false;
    let ends: ReturnType<typeof setTimeout> | undefined;
    const finish = (last: PairingStep) => {
      clearTimeout(ends);
      if (!closed && running.has(step.get().step)) step.set(last);
      if (!running.has(last.step)) pairings.delete(entry);
    };
    const entry = {
      connection: connection ?? -1,
      lost: () => finish({ step: "lost" }),
      changed: (of: number, change: PairingChange) => {
        if (of === number) finish(stepOf(change));
      },
    };
    const cancel = (pairing: number) => void request("phones.cancel", { pairing });
    async function make() {
      if (connection === undefined) return finish({ step: "lost" });
      const opened = await door?.phones.prepare(door.agreement);
      if (opened && "message" in opened) return finish({ step: "failed", message: opened.message });
      const at = door ? undefined : await reached().catch(() => undefined);
      if (closed) return;
      const reply = await request(
        "phones.pair",
        {
          ...(port !== undefined && { port }),
          ...(at && { reached: at }),
          ...(opened && { door: opened.door }),
        },
        pairTimeoutMs,
      );
      if (closed) {
        if (reply.ok && reply.value.state === "code") cancel(reply.value.pairing);
        return;
      }
      if (!reply.ok) return finish({ step: "failed", message: reply.failure.message });
      if (reply.value.state === "unavailable") {
        const { state: _, ...refusal } = reply.value;
        return finish({ step: "unavailable", refusal });
      }
      const code = reply.value;
      number = code.pairing;
      finish({ step: "code", code, ...(opened?.note && { note: opened.note }) });
      ends = setTimeout(() => {
        cancel(code.pairing);
        finish({ step: "expired" });
      }, code.expiresInMs);
    }
    pairings.add(entry);
    void make();
    return {
      step: step.get,
      subscribe: step.subscribe,
      async answer(letIn) {
        const now = step.get();
        if (now.step !== "asked" || number === undefined) return;
        const reply = await request("phones.answer", {
          pairing: number,
          letIn,
          by: ownKept.app(),
        });
        if (!reply.ok) finish({ step: "failed", message: reply.failure.message });
        else if (!letIn) finish({ step: "refused", name: now.name });
      },
      close() {
        if (closed) return;
        closed = true;
        clearTimeout(ends);
        pairings.delete(entry);
        door?.phones.done();
        if (number !== undefined && running.has(step.get().step)) cancel(number);
      },
    };
  }

  return {
    sample: false,
    status: status.get,
    subscribe: status.subscribe,
    pair,
    async remove(id) {
      const list = status.get();
      if (list.status !== "available") return failed("Check the connection and try again.");
      const target = list.phones.find((item) => item.id === id);
      const current = list.phones.find((item) => item.id === list.currentId);
      if (id === list.currentId || (target?.key && target.key === current?.key))
        return failed("You cannot remove this device's current pairing.");
      if (target && mayBeLegacyCaller(target, list.legacyKey))
        return failed("This may be the current pairing. Check it from another device.");
      if (target?.byHub) return failed("Use Remove everywhere in Devices of the hub.");
      const reply = await request("phones.remove", { id });
      if (reply.ok) read();
      return reply;
    },
    async signOutOthers() {
      if (connection === undefined) return failed(appFailures.not_connected);
      if (!canSignOut) return failed(signOutUpdate);
      const reply = await request("phones.signOutOthers", {});
      if (reply.ok) read();
      return reply;
    },
    close() {
      connection = undefined;
      seen = true;
      stopStates();
      stopEvents();
      subscription++;
      for (const pairing of pairings) pairing.lost();
    },
  };
}
