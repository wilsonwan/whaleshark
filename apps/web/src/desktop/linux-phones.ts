import { useEffect, useState } from "react";
import { callable } from "./callable";

/** The way for phones through this Windows computer to its server in Linux. */
export interface PhonesDoor {
  open: boolean;
  step?: "permission" | "linux" | "check";
  /** Why the phones that are let in cannot connect. */
  problem?: string;
}

/** What Windows needs from the person before a phone can connect. */
export type DoorNeeds =
  | { permission: boolean; network?: "public" | "organisation" }
  | { message: string };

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
  prepare(withPublic: boolean): Promise<DoorReply>;
  done(): void;
}

const closed: PhonesDoor = { open: false };
const unreadable = "Whaleshark could not read the answer.";

const record = (value: unknown) =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const text = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 4096;
const failed = (value: unknown) => ({ message: text(value) ? value : unreadable });

function readState(value: unknown): PhonesDoor {
  const { open, step, problem } = record(value);
  return {
    open: open === true,
    ...((step === "permission" || step === "linux" || step === "check") && { step }),
    ...(text(problem) && { problem }),
  };
}

function readNeeds(value: unknown): DoorNeeds {
  const { permission, network, message } = record(value);
  if (typeof permission !== "boolean") return failed(message);
  return {
    permission,
    ...((network === "public" || network === "organisation") && { network }),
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

export function readPhones(value: unknown): DesktopPhones | undefined {
  const { state, onChange, needs, prepare, done } = record(value);
  if (
    !callable(state) ||
    !callable(onChange) ||
    !callable(needs) ||
    !callable(prepare) ||
    !callable(done)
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
    prepare: async (withPublic) => readReply(await answer(() => prepare(withPublic))),
    done: () => void done(),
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
