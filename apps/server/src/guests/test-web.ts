import { homedir } from "node:os";
import { afterEach, expect } from "vite-plus/test";
import { systemSessionClock } from "../timeline.ts";
import { readProgram } from "./files.ts";
import { Host, type GuestAnswer } from "./host.ts";
import type { CopyItem, LinkOrder, Proof } from "./program/wire.ts";
import { hashed, idOf, secretOf, TestGuest } from "./test-guest.ts";
import { plainLauncher } from "./test-launcher.ts";

export let host: Host;
export let answers: GuestAnswer[];
let guests: TestGuest[];
export let proofs: Proof[];
export let launcher: ReturnType<typeof plainLauncher>;
/** What the server says to a browser that wants to be the first. */
let first: boolean;
let outside: string | undefined;

export async function serve(
  change: (name: string, text: string) => string = (_name, text) => text,
) {
  answers = [];
  proofs = [];
  first = true;
  outside = undefined;
  guests = [];
  launcher = plainLauncher(
    () => new Map([...readProgram()].map(([name, text]) => [name, change(name, text)])),
  );
  host = new Host({
    launcher,
    clock: systemSessionClock,
    log: () => {},
    home: homedir(),
    port: () => 0,
    listening: () => {},
    outside: () => outside,
    up: () => {},
    answered(answer) {
      answers.push(answer);
      if (answer.kind === "opened") host.send({ kind: "opened", link: answer.link, ok: first });
      if (answer.kind === "suggestion")
        host.send({ kind: "suggested", link: answer.link, answer: "taken" });
    },
    changed: () => {},
    proved: (proof) => proofs.push(proof),
  });
  expect(await host.ready()).toBeUndefined();
}

export function anotherWasFirst(): void {
  first = false;
}

export function allowOutside(origin: string | undefined): void {
  outside = origin;
  host.moved();
}

/** Ends the program and closes the browsers after each test of the file. */
export function useGuestProgram(): void {
  afterEach(() => {
    for (const guest of guests ?? []) guest.close();
    host?.end();
  });
}

export function browser(): TestGuest {
  const guest = new TestGuest(host.port as number);
  guests.push(guest);
  return guest;
}

export const line = (n: number, text: string, more: Partial<CopyItem> = {}): CopyItem => ({
  n,
  rev: n,
  kind: "answer",
  text,
  state: "done",
  ...more,
});

export function share(items: CopyItem[] = [line(1, "Hello")], more: Partial<LinkOrder> = {}) {
  const id = idOf();
  const secret = secretOf();
  host.send({
    kind: "link",
    link: {
      id,
      secret: hashed(secret),
      key: null,
      origin: `http://127.0.0.1:${host.port}`,
      until: Date.now() + 60_000,
      title: "Fly the kite",
      suggest: false,
      copy: "one",
      away: false,
      ...more,
    },
  });
  host.send({ kind: "items", link: id, items, first: 1 });
  return { id, secret };
}

export async function opened(link: { id: string; secret: string }): Promise<TestGuest> {
  const guest = browser();
  const { status } = await guest.post("/open", link);
  expect(status).toBe(200);
  return guest;
}
