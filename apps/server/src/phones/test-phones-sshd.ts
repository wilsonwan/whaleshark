import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { PairingChange, PairingCode, PairedPhone } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect } from "vite-plus/test";
import { home, root, useSessionServers } from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";
import { KeyHolder, sshdPath, TestSshd } from "./test-sshd.ts";

/** CI must run these tests. Another computer may have no SSH server. */
export const withoutSshd = !sshdPath && !process.env.CI;

/** The SSH server and the file of the running test. The bindings change at every test. */
export let sshd: TestSshd;
export let keysPath: string;
export const mine = "# mine\nssh-rsa AAAA me";

const holders: KeyHolder[] = [];

/**
 * Registers the hooks of a file whose tests each get an SSH server and a scratch home folder.
 * `penalties` is what the SSH server does to who often does not sign in, as `sshd_config` has it.
 */
export function registerPhoneHooks(penalties?: string): void {
  useSessionServers();

  beforeEach(async () => {
    expect(home).not.toBe(userInfo().homedir);
    keysPath = join(home, ".ssh/authorized_keys");
    mkdirSync(join(home, ".ssh"), { mode: 0o700 });
    writeFileSync(keysPath, mine, { mode: 0o600 });
    sshd = await TestSshd.start(root, home, [], undefined, penalties);
  });

  afterEach(() => {
    for (const one of holders.splice(0)) one.close();
    sshd.stop();
  });
}

export const keys = () => readFileSync(keysPath, "utf8");

export function holder(
  seed?: Uint8Array,
  server: { port: number; hostKey: string } = sshd,
): KeyHolder {
  const made = new KeyHolder(root, server, seed);
  holders.push(made);
  return made;
}

/** Reads a code as a phone does, and holds its one-time key. */
export function scan({ text }: PairingCode): KeyHolder {
  const seed = Buffer.from(/^once (\S+)$/m.exec(text)![1]!, "base64");
  const [, port, hostKey] = /^addr 127\.0\.0\.1 (\d+) (ssh-ed25519 \S+)$/m.exec(text)!;
  return holder(seed, { port: Number(port), hostKey: hostKey! });
}

export async function makeCode(app: ProtocolClient): Promise<PairingCode> {
  const made = await app.client.call("phones.pair", { port: sshd.port });
  if (made.state !== "code") throw new Error(made.message);
  return made;
}

/** Waits for a change that the dialog shows. */
export function change<S extends PairingChange["state"]>(
  app: ProtocolClient,
  state: S,
): Promise<Extract<PairingChange, { state: S }>> {
  return app.waitForChange(() => {
    for (const event of app.events)
      if (event.name === "phones.pairing" && event.data.change.state === state)
        return event.data.change as Extract<PairingChange, { state: S }>;
    return undefined;
  }, 15_000);
}

export async function letIn(app: ProtocolClient, phone: KeyHolder, name = "Pixel"): Promise<void> {
  const code = await makeCode(app);
  const ask = scan(code).ask(phone.publicKey, name);
  await ask.status("waiting");
  await app.client.call("phones.answer", { pairing: code.pairing, letIn: true });
  await ask.status("let-in");
  expect(await ask.ended).toBe(0);
}

export const list = async (app: ProtocolClient): Promise<PairedPhone[]> =>
  (await app.client.call("phones.subscribe", {})).phones;
