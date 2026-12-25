import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { connectionNumbers } from "../apps/desktop/src/server-connection";
import {
  AskpassServer,
  type Prompt,
  type PromptPage,
} from "../apps/desktop/src/ssh/askpass-server";
import { sshLinks } from "../apps/desktop/src/ssh/link";
import { MachineRegistry } from "../apps/desktop/src/ssh/machines";
import { OwnSshFiles } from "../apps/desktop/src/ssh/own-files";
import { writeServerShim } from "../apps/desktop/src/ssh/stand-in";
import { MachineStore } from "../apps/desktop/src/ssh/store";
import { helper, serverMain, trackedSpawn } from "../apps/desktop/src/ssh/test-support";
import { lifetimeVariable, sshPortVariable, TestSshd } from "../apps/server/src/phones/test-sshd";
import {
  connectProtocolClient,
  startTestServer,
  type ProtocolClient,
} from "../apps/server/src/test-support";
import type { DesktopServer } from "../apps/web/src/desktop";
import type { MachineSummary } from "../apps/web/src/machines/interface";
import { createMachinesStore } from "../apps/web/src/machines/store";
import { createComputerList } from "../apps/web/src/other-computers/list";
import { createOtherComputers } from "../apps/web/src/other-computers/source";
import { createKept } from "../apps/web/src/saved-settings/kept";
import { createSync } from "../apps/web/src/saved-settings/sync";
import { mergedSource } from "../apps/web/src/sessions/merged-source";
import { createServerSource } from "../apps/web/src/sessions/server-source";
import { fastBackoff, pageBridge, until } from "./desktop-support";
import { memoryStorage } from "./saved-settings-app";

const app = { name: "whaleshark-desktop", version: "0.0.0" };
export const user = userInfo().username;

/** A computer with its own home folder, SSH server and Whaleshark server. */
export async function startComputer(root: string, name: string, lifetimeMs?: number) {
  const home = join(root, name);
  if (home === userInfo().homedir) throw new Error("A test must not use the real home folder");
  const dataDir = join(home, ".whaleshark");
  const keysFile = join(home, ".ssh/authorized_keys");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(home, ".ssh"), { mode: 0o700 });
  writeFileSync(keysFile, "", { mode: 0o600 });
  let sshd = await TestSshd.start(root, home);
  const server = startTestServer("phones", ["run", "--data-dir", dataDir], {
    env: {
      HOME: home,
      SHELL: "/bin/sh",
      [sshPortVariable]: String(sshd.port),
      ...(lifetimeMs !== undefined && { [lifetimeVariable]: String(lifetimeMs) }),
    },
  });
  await server.waitForLog(/^Listening on /m);
  writeServerShim(home, { main: serverMain, dataDir });
  const client: ProtocolClient = await connectProtocolClient(join(dataDir, "server.sock"));
  await client.client.call("settings.update", { displayName: name });
  return {
    name,
    client: client.client,
    get port() {
      return sshd.port;
    },
    get hostKey() {
      return sshd.hostKey;
    },
    keys: () => readFileSync(keysFile, "utf8"),
    letIn: (publicKey: string) => appendFileSync(keysFile, `${publicKey}\n`),
    /** Another SSH server answers at the same address from now on. */
    async takeOver() {
      const { port } = sshd;
      sshd.stop();
      sshd = await TestSshd.start(root, home, [], port);
    },
    close() {
      client.close();
      sshd.stop();
    },
  };
}
export type Computer = Awaited<ReturnType<typeof startComputer>>;

export interface DeviceOptions {
  /** The computers this device is let in at with its person's own key, and connected to. */
  knows: readonly Computer[];
  /** Stands between the app and the server of a connection. */
  between?: (server: DesktopServer, machine: string) => DesktopServer;
}

/** Linux limits the path of a socket to 107 bytes, which a long `TMPDIR` alone can use up. */
const shortFolderPrefix = "/tmp/ws-run-";

/** A desktop app of the person, with a key and an SSH configuration of its own. */
export async function startDevice(root: string, name: string, { knows, between }: DeviceOptions) {
  const folder = join(root, name);
  mkdirSync(folder);
  const key = join(folder, "person-key");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", name, "-f", key]);
  const knownHosts = join(folder, "known_hosts");
  writeFileSync(
    knownHosts,
    knows.map(({ port, hostKey }) => `[127.0.0.1]:${port} ${hostKey}\n`).join(""),
  );
  const config = join(folder, "config");
  writeFileSync(
    config,
    [
      "GlobalKnownHostsFile none",
      `UserKnownHostsFile ${knownHosts}`,
      `IdentityFile ${key}`,
      "IdentitiesOnly yes",
      "IdentityAgent none",
      "",
    ].join("\n"),
  );
  for (const computer of knows) computer.letIn(readFileSync(`${key}.pub`, "utf8").trim());
  const data = join(folder, "data");
  const store = new MachineStore(data);
  store.write({
    machines: knows.map(({ port }, index) => ({
      id: String(index + 1).padStart(12, "0"),
      name: `127.0.0.1`,
      host: "127.0.0.1",
      port,
      user,
      connectAtStart: true,
    })),
  });
  const processes = trackedSpawn();
  const run = mkdtempSync(shortFolderPrefix);
  const files = new OwnSshFiles(data);
  const prompts = new AskpassServer();
  const links = sshLinks({
    app,
    files,
    prompts,
    env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: run },
    home: folder,
    extraArgs: ["-F", config],
    spawn: processes.spawn,
    log: () => {},
    nextConnection: connectionNumbers(),
    backoff: fastBackoff,
  });
  if (!(await prompts.listen(links.folder, process.execPath, helper)))
    throw new Error("The SSH prompts of a test did not start");
  const shown: Prompt[] = [];
  const page: PromptPage = {
    show(prompt) {
      if (prompt) shown.push(prompt);
    },
    open: () => {},
  };
  prompts.attach(page);
  const registry = new MachineRegistry({ store, files, deviceName: () => name, ...links });
  const { desktop } = pageBridge(registry.server, registry.machines);
  const storage = memoryStorage();
  const kept = createKept(() => storage);
  const sync = createSync(kept, () => storage);
  const machines = createMachinesStore(desktop.machines!);
  const list = createComputerList(kept, () => kept.get("sameEverywhere")?.value !== false);
  const others = createOtherComputers({
    list,
    desktop: desktop.machines!,
    machines: () => machines.get().machines,
    onMachines: (listener) => machines.subscribe(listener),
  });
  const source = mergedSource(machines, ({ id }, slots) => {
    const plain = desktop.machines!.server(id);
    const server = between?.(plain, id) ?? plain;
    const part = createServerSource(server, true, slots, id);
    const stops = [sync.follow(id, server), others.follow(id, server)];
    const close = part.close.bind(part);
    part.close = () => {
      for (const stop of stops) stop();
      close();
    };
    return part;
  });
  const stop = machines.start();
  registry.start();
  const row = (computer: Computer): MachineSummary | undefined =>
    machines.get().machines.find(({ port }) => port === computer.port);
  return {
    name,
    folder,
    /** Every question that `ssh` had for the person. */
    shown,
    answer: ({ machine, id }: Prompt, value: string) =>
      prompts.respond(page, "answer", machine, id, value),
    publicKey: readFileSync(`${key}.pub`, "utf8").trim(),
    others,
    kept,
    machines: registry.machines,
    row,
    isConnected: (computer: Computer) => row(computer)?.state.state === "connected",
    sees: (computer: Computer) =>
      others.others().find(({ addresses }) => addresses.some(({ port }) => port === computer.port)),
    connected: (computer: Computer) =>
      until(
        () => row(computer)?.state.state === "connected" && row(computer)?.serverId !== undefined,
        `${name} to be connected to ${computer.name}`,
      ),
    close() {
      others.close();
      stop();
      sync.reset();
      source.close();
      registry.close();
      processes.killAll();
      prompts.close();
      rmSync(run, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
export type Device = Awaited<ReturnType<typeof startDevice>>;
