import { homedir } from "node:os";
import { type TestContext, expect } from "vite-plus/test";
import { systemSessionClock } from "../timeline.ts";
import { readProgram } from "./files.ts";
import { Host, type GuestAnswer } from "./host.ts";
import type { CopyItem, LinkOrder, Proof } from "./program/wire.ts";
import { hashed, idOf, secretOf, TestGuest } from "./test-guest.ts";
import { plainLauncher } from "./test-launcher.ts";

export const line = (n: number, text: string, more: Partial<CopyItem> = {}): CopyItem => ({
  n,
  rev: n,
  kind: "answer",
  text,
  state: "done",
  ...more,
});

export async function serve(
  { onTestFinished }: TestContext,
  change: (name: string, text: string) => string = (_name, text) => text,
) {
  const answers: GuestAnswer[] = [];
  const proofs: Proof[] = [];
  let first = true;
  let outside: string | undefined;
  const guests: TestGuest[] = [];
  const launcher = plainLauncher(
    () => new Map([...readProgram()].map(([name, text]) => [name, change(name, text)])),
  );
  const host = new Host({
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
  onTestFinished(() => {
    for (const guest of guests) guest.close();
    host.end();
  });
  expect(await host.ready()).toBeUndefined();
  const keyHashes = () =>
    answers.flatMap((answer) => (answer.kind === "opened" ? [answer.key] : []));
  return {
    host,
    launcher,
    answers,
    proofs,
    keyHashes,
    anotherWasFirst,
    allowOutside,
    browser,
    share,
    opened,
  };

  function anotherWasFirst(): void {
    first = false;
  }

  function allowOutside(origin: string | undefined): void {
    outside = origin;
    host.moved();
  }

  function browser(): TestGuest {
    const guest = new TestGuest(host.port as number);
    guests.push(guest);
    return guest;
  }

  function share(items: CopyItem[] = [line(1, "Hello")], more: Partial<LinkOrder> = {}) {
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

  async function opened(link: { id: string; secret: string }): Promise<TestGuest> {
    const guest = browser();
    const { status } = await guest.post("/open", link);
    expect(status).toBe(200);
    return guest;
  }
}
