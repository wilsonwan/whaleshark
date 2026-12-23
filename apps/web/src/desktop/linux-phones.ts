import { useEffect, useState } from "react";
import { callable } from "./callable";

/** The way for phones through this Windows computer to its server in Linux. */
export interface PhonesDoor {
  open: boolean;
  step?: "permission" | "linux" | "check";
  /** Why the phones that are let in cannot connect. */
  problem?: string;
  /** An update is all that keeps them out. `networks` is what the person agreed to before. */
  renew?: { networks: OpenNetwork[]; later: boolean };
  /** The kinds of network that the person agreed to, while Windows has the rule. */
  agreed?: OpenNetwork[];
}

export type OpenNetwork = "public" | "organisation";

/** What Windows needs from the person before a phone can connect. */
export type DoorNeeds =
  | {
      permission: boolean;
      /** The permission turns off a rule that blocks this app. */
      blocked?: true;
      /** The kind of this network, while it is kept out. */
      network?: OpenNetwork;
    }
  | { message: string };

/** What the person agreed to: a kind of network to let in, and a blocking rule to turn off. */
export interface DoorAgreement {
  network?: OpenNetwork;
  unblock: boolean;
}

export type RuleReply = { ok: true } | { ok: false; message: string };

export type DoorReply =
  | {
      door: { port: number; addresses: { address: string; tailnet: boolean }[] };
      note?: string;
    }
  | { message: string };

export interface DesktopPhones {
  state(): Promise<PhonesDoor>;
  onChange(listener: (state: PhonesDoor) => void): () => void;
  needs(): Promise<DoorNeeds>;
  /** Opens the way until `done`. Windows may ask for permission. */
  prepare(agreement: DoorAgreement): Promise<DoorReply>;
  done(): void;
  /** Lets phones in again after an update. Windows asks for permission. */
  renew(): Promise<RuleReply>;
  /** Not to be asked again for this version. */
  later(): void;
  /** Takes back what the person agreed to. Windows asks for permission. */
  stopAllowing(network: OpenNetwork): Promise<RuleReply>;
}

const closed: PhonesDoor = { open: false };
const unreadable = "Whaleshark could not read the answer.";

const record = (value: unknown) =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const text = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 4096;
const failed = (value: unknown) => ({ message: text(value) ? value : unreadable });

const isOpenNetwork = (value: unknown): value is OpenNetwork =>
  value === "public" || value === "organisation";

function readState(value: unknown): PhonesDoor {
  const { open, step, problem, renew, agreed } = record(value);
  const { networks, later } = record(renew);
  return {
    open: open === true,
    ...((step === "permission" || step === "linux" || step === "check") && { step }),
    ...(text(problem) && { problem }),
    ...(Array.isArray(networks) && {
      renew: { networks: networks.filter(isOpenNetwork), later: later === true },
    }),
    ...(Array.isArray(agreed) && { agreed: agreed.filter(isOpenNetwork) }),
  };
}

function readNeeds(value: unknown): DoorNeeds {
  const { permission, blocked, network, message } = record(value);
  if (typeof permission !== "boolean") return failed(message);
  return {
    permission,
    ...(blocked === true && { blocked }),
    ...(isOpenNetwork(network) && { network }),
  };
}

function readReply(value: unknown): DoorReply {
  const { door, note, message } = record(value);
  const { port, addresses } = record(door);
  if (typeof port !== "number" || !Array.isArray(addresses)) return failed(message);
  const read = addresses.flatMap((item: unknown) => {
    const { address, tailnet } = record(item);
    return text(address) ? [{ address, tailnet: tailnet === true }] : [];
  });
  return { door: { port, addresses: read }, ...(text(note) && { note }) };
}

function readRule(value: unknown): RuleReply {
  const { ok, message } = record(value);
  return ok === true ? { ok } : { ok: false, ...failed(message) };
}

export function readPhones(value: unknown): DesktopPhones | undefined {
  const { state, onChange, needs, prepare, done, renew, later, stopAllowing } = record(value);
  if (
    !callable(state) ||
    !callable(onChange) ||
    !callable(needs) ||
    !callable(prepare) ||
    !callable(done) ||
    !callable(renew) ||
    !callable(later) ||
    !callable(stopAllowing)
  )
    return;
  const answer = (ask: () => unknown) =>
    Promise.resolve()
      .then(ask)
      .catch(() => null);
  return {
    state: async () => readState(await answer(() => state())),
    onChange: (listener) => {
      const off: unknown = onChange((next: unknown) => listener(readState(next)));
      return () => {
        if (callable(off)) off();
      };
    },
    needs: async () => readNeeds(await answer(() => needs())),
    prepare: async ({ network, unblock }) =>
      readReply(await answer(() => prepare(network, unblock))),
    done: () => void done(),
    renew: async () => readRule(await answer(() => renew())),
    stopAllowing: async (network) => readRule(await answer(() => stopAllowing(network))),
    later: () => void later(),
  };
}

export function usePhonesDoor(phones: DesktopPhones | undefined): PhonesDoor {
  const [state, setState] = useState(closed);
  useEffect(() => {
    if (!phones) return;
    let told = false;
    let active = true;
    const off = phones.onChange((next) => {
      told = true;
      setState(next);
    });
    void phones.state().then((first) => {
      if (active && !told) setState(first);
    });
    return () => {
      active = false;
      off();
    };
  }, [phones]);
  return state;
}
