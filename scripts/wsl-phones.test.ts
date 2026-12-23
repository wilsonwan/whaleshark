import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";
import { basename, dirname, join } from "node:path";
import type { PairingCode } from "../packages/protocol/src/index.ts";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { killRunningSsh } from "../apps/desktop/src/ssh/carrier.ts";
import { temporaryFolder } from "../apps/desktop/src/ssh/test-support.ts";
import { platformFor } from "../apps/desktop/src/platform.ts";
import { doorPort } from "../apps/desktop/src/wsl/door.ts";
import { doorAddresses, firstAddress } from "../apps/desktop/src/wsl/door-addresses.ts";
import { Firewall } from "../apps/desktop/src/wsl/firewall.ts";
import { LinuxPhones } from "../apps/desktop/src/wsl/phones.ts";
import { runPowerShell } from "../apps/desktop/src/wsl/powershell.ts";
import {
  chooseSystem,
  inLinux,
  minute,
  name,
  releases,
  startApp,
  user,
} from "../apps/desktop/src/wsl/real-support.ts";
import { KeyHolder } from "../apps/server/src/phones/test-sshd.ts";

const slow = { timeout: minute, interval: 250 };
/** `sh` ends well whatever the answer is. */
const is = async (question: string) =>
  (await inLinux(`systemctl ${question} 2>/dev/null; true`, true)).trim();

const windows = { env: process.env, platform: platformFor("win32"), spawn };
async function inWindows(script: string) {
  const done = await runPowerShell(
    `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; ${script}; exit 0`,
    minute,
    windows,
  );
  expect(done, script).toMatchObject({ exitCode: 0 });
  return done!.output.trim();
}
const ourRules = "Get-NetFirewallRule -Group 'Whaleshark phones' -ErrorAction SilentlyContinue";
const removeRules = () => inWindows(`${ourRules} | Remove-NetFirewallRule`);
const blocking = "'Whaleshark test block'";

/** `ssh` on Windows stands in for a phone. It comes in by this computer's address in its network. */
describe.skipIf(!name)("phones and the server in WSL", { timeout: 5 * minute }, () => {
  let app: Awaited<ReturnType<typeof startApp>>;
  let phones: LinuxPhones;
  const firewall = new Firewall(process.execPath, doorPort, windows);
  let folder: string;
  let remove: () => Promise<void>;
  const holders: KeyHolder[] = [];
  const logs: string[] = [];

  let address: string;

  beforeAll(async () => {
    await removeRules();
    const [current] = doorAddresses(networkInterfaces(), await firstAddress());
    address = current!.address;
    await inWindows(
      `Set-NetFirewallProfile -All -Enabled True; Set-NetConnectionProfile -InterfaceAlias '${current!.adapter}' -NetworkCategory Public`,
    );
    ({ path: folder, remove } = await temporaryFolder());
    await chooseSystem(folder);
    app = await startApp(folder, releases()[1]!);
    await app.until({ state: "not-running" });
    const program = '"$HOME/.local/share/whaleshark/server/current/';
    await inLinux(
      `export XDG_RUNTIME_DIR=/run/user/$(id -u); ${program}node" ${program}lib/main.js" install`,
    );
    app.linux.connection.retry("person");
    await app.until({ state: "connected" });
    phones = new LinuxPhones({
      linux: app.linux,
      connection: app.linux.connection,
      firewall,
      program: process.execPath,
      folder,
      log: (line) => logs.push(line),
    });
  }, 3 * minute);
  afterAll(async () => {
    for (const holder of holders) holder.close();
    phones?.close();
    app?.close();
    killRunningSsh();
    await removeRules();
    await inWindows(
      `Get-NetFirewallRule -DisplayName ${blocking} -ErrorAction SilentlyContinue | Remove-NetFirewallRule`,
    );
    await remove?.();
  });

  const call = async <T>(method: string, params: object) => {
    const reply = await app.linux.connection.request(method, params, undefined);
    expect(reply).toMatchObject({ outcome: "result" });
    return (reply as { result: T }).result;
  };
  const list = async () =>
    (await call<{ phones: { id: string; connected: boolean }[] }>("phones.subscribe", {})).phones;

  async function makeCode() {
    const ready = await phones.prepare({ network: "public" });
    expect(ready, logs.join("\n")).toHaveProperty("door");
    const { door } = ready as Extract<typeof ready, { door: unknown }>;
    const code = await call<PairingCode>("phones.pair", { door });
    expect(code).toMatchObject({ state: "code", user });
    const [, host, port, hostKey] = /^addr (\S+) (\d+) (ssh-ed25519 \S+)$/m.exec(code.text)!;
    const own = Object.values(networkInterfaces()).flatMap((entries = []) => entries);
    expect(own).toContainEqual(expect.objectContaining({ address: host, internal: false }));
    expect(Number(port)).toBe(doorPort);
    const server = { host: host!, port: Number(port), hostKey: hostKey!, user };
    const holder = (seed?: Uint8Array) => {
      const made = new KeyHolder(folder, server, seed);
      holders.push(made);
      return made;
    };
    return { code, once: Buffer.from(/^once (\S+)$/m.exec(code.text)![1]!, "base64"), holder };
  }

  /** Linux is another computer to Windows, so its firewall decides about this. */
  const fromLinux = async () =>
    (
      await inLinux(
        `timeout 10 bash -c 'exec 3<>/dev/tcp/${address}/${doorPort} && printf "SSH-2.0-Test\\r\\n" >&3 && head -c 8 <&3' 2>/dev/null; true`,
      )
    ).trim();

  test("opens only with the rule of the firewall, and closes when the rule goes", async () => {
    await inWindows(
      `New-NetFirewallRule -DisplayName ${blocking} -Direction Inbound -Action Block -Program '${process.execPath}' | Out-Null`,
    );
    const isOn = () => inWindows(`"$((Get-NetFirewallRule -DisplayName ${blocking}).Enabled)"`);
    expect(await phones.needs()).toEqual({ permission: true, blocked: true, network: "public" });
    expect(await phones.prepare()).toEqual({
      message: expect.stringContaining("has a rule that blocks Whaleshark"),
    });
    expect(await isOn()).toBe("True");
    expect(await phones.prepare({ unblock: true })).toEqual({
      message: expect.stringContaining("does not count it as private"),
    });
    expect(phones.state).toEqual({ open: false });
    expect(await isOn()).toBe("False");
    const onlyOrganisations = { networks: ["organisation"], unblock: false } as const;
    expect(await firewall.allow(onlyOrganisations)).toBe("done");
    expect(await phones.needs()).toEqual({ permission: false, network: "public" });

    expect(await phones.prepare({ network: "public" }), logs.join("\n")).toHaveProperty(
      "door.port",
      doorPort,
    );
    expect(await phones.needs()).toEqual({ permission: false });
    const rules = JSON.parse(
      await inWindows(
        `ConvertTo-Json -Compress @(${ourRules} | Sort-Object DisplayName | ForEach-Object { $app = $_ | Get-NetFirewallApplicationFilter; $port = $_ | Get-NetFirewallPortFilter; "$($_.DisplayName)|$($_.Profile)|$($_.Direction)|$($_.Action)|$($app.Program)|$($port.Protocol)|$($port.LocalPort)" })`,
      ),
    ) as string[];
    const rest = `Inbound|Allow|${process.execPath}|TCP|${doorPort}`.toLowerCase();
    expect(rules.map((rule) => rule.toLowerCase())).toEqual([
      `whaleshark phones on networks of organisations|domain|${rest}`,
      `whaleshark phones on private networks|private|${rest}`,
      `whaleshark phones on public networks|public|${rest}`,
      `whaleshark phones over tailscale|domain, private, public|${rest}`,
    ]);

    expect(phones.state.agreed).toEqual(["public", "organisation"]);
    expect(await phones.stopAllowing("organisation")).toEqual({ ok: true });
    expect(phones.state.agreed).toEqual(["public"]);
    expect(await fromLinux()).toBe("SSH-2.0-");
    expect(await firewall.allow(onlyOrganisations)).toBe("done");
    expect(await fromLinux()).toBe("");
    await removeRules();
    expect(phones.state.open).toBe(true);
    expect(await fromLinux()).toBe("");
    phones.done();
    await vi.waitFor(() => expect(phones.state.open).toBe(false), slow);
  });

  test("lets a phone in over the network, and the SSH server goes with the last one", async () => {
    expect(await is("is-enabled ssh.socket")).not.toBe("enabled");
    expect(phones.state.open).toBe(false);
    const { code, once, holder } = await makeCode();
    expect(await is("is-active ssh.socket ssh.service")).toBe("inactive\ninactive");

    const phone = holder();
    expect((await phone.run("true")).stderr).toMatch(/Permission denied/);
    const ask = holder(once).ask(phone.publicKey, "Pixel");
    await ask.status("waiting");
    await call("phones.answer", { pairing: code.pairing, letIn: true });
    await ask.status("let-in");
    phones.done();

    for (const [holds, args] of [
      [holder(), []],
      [holder(once), []],
      [phone, ["-l", "root"]],
      [phone, ["-o", "PreferredAuthentications=password,keyboard-interactive,none"]],
    ] as const)
      expect(await holds.run("true", { args: [...args] })).toMatchObject({
        code: 255,
        stdout: "",
        stderr: expect.stringContaining("Permission denied (publickey)"),
      });
    const through = await phone.run(undefined, { args: ["-W", "127.0.0.1:22"] });
    expect(through).toMatchObject({ code: 255, stdout: "" });
    expect(through.stderr).toMatch(/administratively prohibited/);
    expect((await phone.run("id -un")).stdout).toBe(`${user}\n`);

    const attached = await phone.attach();
    expect((await attached.client.call("directory.subscribe", {})).entities).toBeDefined();
    const [entry] = await list();
    expect(entry).toMatchObject({ name: "Pixel", connected: true });
    expect(phones.state).toEqual({ open: true, agreed: ["public"] });
    await removeRules();
    phones.done();
    await attached.ended;
    await vi.waitFor(() => expect(phones.state.problem).toMatch(/no longer lets phones in/), slow);
    expect(phones.state.open).toBe(false);
    const before = join(dirname(process.execPath), "before", basename(process.execPath));
    const old = new Firewall(before, doorPort, windows);
    expect(await old.allow({ networks: ["public"], unblock: false })).toBe("done");
    phones.done();
    const renew = { networks: ["public"], later: false };
    await vi.waitFor(() => expect(phones.state.renew).toEqual(renew), slow);
    expect(await phones.renew()).toEqual({ ok: true });
    expect(phones.state).toEqual({ open: true, agreed: ["public"] });
    expect((await phone.run("id -un")).stdout).toBe(`${user}\n`);
    expect((await old.read())?.rules.private).toBe(false);
    await removeRules();
    expect(await phones.prepare({ network: "public" })).toHaveProperty("door");
    expect((await phone.run("id -un")).stdout).toBe(`${user}\n`);
    phones.done();
    await call("phones.remove", { id: entry!.id });
    await vi.waitFor(() => expect(phones.state.open).toBe(false), slow);
    await vi.waitFor(
      async () => expect(await inLinux("ls /etc | grep -c whaleshark-phones; true")).toBe("0\n"),
      slow,
    );
    expect((await phone.run("true")).stderr).not.toMatch(/Permission denied/);
  });

  test("leaves the SSH server of the person as it was, and takes none of their keys", async () => {
    await inLinux("systemctl enable --now ssh.socket", true);
    const settings = "cat /etc/ssh/sshd_config /etc/ssh/sshd_config.d/* 2>/dev/null; true";
    const before = await inLinux(settings, true);
    const { code, holder } = await makeCode();
    const person = holder();
    const key = `ssh-ed25519 ${person.sshKey}`;
    await inLinux(`echo '${key}' >> "$HOME/.ssh/authorized_keys"`);
    expect((await person.run("true")).stderr).toMatch(/Permission denied/);
    const greeting = "exec 3<>/dev/tcp/127.0.0.1/22 && head -c 8 <&3";
    expect(await inLinux(`bash -c '${greeting}'`)).toBe("SSH-2.0-");
    await call("phones.cancel", { pairing: code.pairing });
    phones.done();
    await vi.waitFor(async () => {
      expect(await is("is-active whaleshark-phones.socket")).toBe("inactive");
    }, slow);
    expect(await is("is-active ssh.socket")).toBe("active");
    expect(await inLinux(`bash -c '${greeting}'`)).toBe("SSH-2.0-");
    expect(await inLinux(settings, true)).toBe(before);
    const kept = await inLinux('cat "$HOME/.ssh/authorized_keys"');
    expect(kept.split("\n").filter(Boolean)).toEqual([key]);
  });
});
