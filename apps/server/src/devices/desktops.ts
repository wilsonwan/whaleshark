import { randomUUID } from "node:crypto";
import {
  maxDeviceNameLength,
  maxDevices,
  type Device,
  type DeviceAct,
  type DeviceList,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import type { SessionClock } from "../timeline.ts";
import { desktopSetup, launchDesktop, recoverDesktops, type DesktopHost } from "./desktop-host.ts";
import type { DeviceUses } from "./device-use.ts";
import type { ComputerMemory } from "./emulator-starts.ts";
import { DeviceRefused } from "./platform.ts";

const idleMs = 30 * 60_000;
const minFree = 256 * 1024 ** 2;

export interface DesktopOptions {
  dataDir: string;
  directory: Directory;
  launch?: typeof launchDesktop;
  setup?: typeof desktopSetup;
}

interface Options extends DesktopOptions {
  clock: SessionClock;
  uses: DeviceUses;
  memory(): ComputerMemory;
  changed(): void;
  log(line: string): void;
}

interface Running {
  id: string;
  session: string;
  ready: Promise<DesktopHost>;
  host?: DesktopHost;
  closing?: Promise<void>;
  users: number;
  timer?: unknown;
}

export function desktopId(device: string) {
  return device.startsWith("desktop/");
}

export class Desktops {
  readonly #options: Options;
  readonly #running = new Map<string, Running>();
  readonly #recovered: Promise<void>;
  #problem: DeviceList["desktopSetup"];
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
    options.directory.observeSessions({
      changed: (previous, current) => {
        if (!this.#running.has(current.id)) return;
        if ("removed" in current.data || current.data.archivedAt != null)
          this.#withdraw(current.id);
        else if (previous?.data.title !== current.data.title) options.changed();
      },
      removed: (id) => this.#withdraw(id),
      log: (line) => options.log(line),
    });
    this.#recovered = recoverDesktops(options.dataDir).catch(() => {
      this.#closed = true;
      options.log("Could not clear the previous Linux desktops.");
    });
  }

  #title(session: string) {
    const data = this.#options.directory.get("session", session)?.data;
    return data?.archivedAt == null ? data?.title : undefined;
  }
  check() {
    this.#problem = (this.#options.setup ?? desktopSetup)();
    this.#options.changed();
  }

  rows(): Device[] {
    return [...this.#running.values()].flatMap(({ id, session, closing, host }) => {
      const title = this.#title(session);
      if (!host || closing || title === undefined) return [];
      const name = Array.from(title || "Desktop")
        .slice(0, maxDeviceNameLength)
        .join("");
      const use = this.#options.uses.of(id);
      return [
        {
          id,
          session,
          name,
          kind: "desktop",
          platform: "linux",
          state: "ready",
          ...(use && { use }),
        },
      ];
    });
  }

  shown(list: DeviceList): DeviceList {
    return {
      ...list,
      ...(this.#problem && { desktopSetup: this.#problem }),
      devices: [...this.rows(), ...list.devices].slice(0, maxDevices),
    };
  }

  async start(session: string) {
    await this.#recovered;
    const options = this.#options;
    if (this.#closed || this.#title(session) === undefined)
      throw new DeviceRefused("There is no open session for this desktop.");
    const running = this.#running.get(session);
    if (running) {
      if (running.closing) throw new DeviceRefused("The desktop is still stopping.");
      await running.ready;
      if (running.closing) throw new DeviceRefused("The desktop was stopped.");
      this.#idle(running);
      return running.id;
    }
    if (this.#running.size >= 3)
      throw new DeviceRefused("Three desktops are already running. Stop one first.");
    if ((options.memory().free ?? 0) < minFree)
      throw new DeviceRefused("There is too little free memory to start a desktop.");
    this.check();
    if (this.#problem)
      throw new DeviceRefused("The desktop needs " + this.#problem.missing.join(", ") + ".");
    const id = "desktop/" + randomUUID();
    const ready = (options.launch ?? launchDesktop)(options.dataDir, () => this.#withdraw(session));
    const desk: Running = { session, id, ready, users: 0 };
    this.#running.set(session, desk);
    try {
      desk.host = await ready;
    } catch (error) {
      this.#running.delete(session);
      throw error instanceof DeviceRefused
        ? error
        : new DeviceRefused("The desktop could not start.");
    }
    if (desk.closing) throw new DeviceRefused("The desktop was stopped.");
    this.#idle(desk);
    options.changed();
    return id;
  }

  #get(id: string) {
    const desk = [...this.#running.values()].find((d) => d.id === id);
    if (!desk || desk.closing || !desk.host)
      throw new DeviceRefused("This desktop is no longer running.");
    return desk;
  }

  #idle(desk: Running) {
    const { clock } = this.#options;
    clock.clearTimeout(desk.timer);
    if (!desk.users && !desk.closing)
      desk.timer = clock.setTimeout(() => this.#withdraw(desk.session), idleMs);
  }

  watch(id: string) {
    const desk = this.#get(id);
    desk.users++;
    this.#idle(desk);
    return {
      path: desk.host!.socket,
      keepClipboard: desk.host!.keepClipboard,
      leave: () => {
        desk.users--;
        this.#idle(desk);
      },
    };
  }

  async run<T>(
    session: string,
    act: DeviceAct,
    signal: AbortSignal,
    work: (desktop: Pick<DesktopHost, "socket" | "env">) => Promise<T>,
  ) {
    signal.throwIfAborted();
    const id = await this.start(session);
    const { leave } = this.watch(id);
    try {
      return await this.#options.uses.run(id, session, act, signal, () => {
        const { socket, env } = this.#get(id).host!;
        return work({ socket, env: { ...env } });
      });
    } finally {
      leave();
    }
  }

  #withdraw(session: string) {
    const desk = this.#running.get(session);
    if (desk)
      void this.#end(desk).catch(() => this.#options.log("Could not stop a Linux desktop."));
  }

  async stop(id: string) {
    await this.#end(this.#get(id));
  }

  #end(desk: Running) {
    if (!desk.closing) {
      this.#options.clock.clearTimeout(desk.timer);
      desk.closing = desk.ready
        .then(
          (host) => host.close(),
          () => {},
        )
        .finally(() => this.#running.delete(desk.session));
      this.#options.changed();
    }
    return desk.closing;
  }

  async close() {
    this.#closed = true;
    await this.#recovered;
    await Promise.all([...this.#running.values()].map((desk) => this.#end(desk)));
  }
}
