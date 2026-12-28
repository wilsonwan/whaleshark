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
import { DesktopDriver } from "./desktop-driver.ts";
import { DesktopInstall, type AskInstall } from "./desktop-install.ts";
import { desktopSetup, launchDesktop, recoverDesktops, type DesktopHost } from "./desktop-host.ts";
import type { DeviceUses } from "./device-use.ts";
import type { ComputerMemory } from "./emulator-starts.ts";
import { DeviceRefused } from "./platform.ts";

const idleMs = 30 * 60_000;
/** A program can close one window some time before it opens the next. */
const emptyAfterMs = 1_500;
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
  driver?: DesktopDriver;
  seenAtTouch?: number;
  closing?: Promise<void>;
  users: number;
  viewers: number;
  unwatchWindows?: (() => void) | undefined;
  emptyTimer?: unknown;
  isEmpty: boolean;
  provisional: boolean;
  stopped: AbortController;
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
  #install?: DesktopInstall;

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
    return [...this.#running.values()].flatMap(({ id, session, closing, host, isEmpty }) => {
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
          ...(isEmpty && { isEmpty }),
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

  async start(session: string, provisional = false) {
    await this.#recovered;
    const options = this.#options;
    if (this.#closed || this.#title(session) === undefined)
      throw new DeviceRefused("There is no open session for this desktop.");
    const running = this.#running.get(session);
    if (running) {
      if (running.closing) throw new DeviceRefused("The desktop is still stopping.");
      if (!provisional) running.provisional = false;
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
    if (this.#problem && !this.#problem.forVideo)
      throw new DeviceRefused(
        "The desktop needs " +
          this.#problem.missing.join(", ") +
          "." +
          (this.#problem.command ? " Run " + this.#problem.command : ""),
      );
    const id = "desktop/" + randomUUID();
    const ready = (options.launch ?? launchDesktop)(options.dataDir, () => this.#withdraw(session));
    const desk: Running = {
      session,
      id,
      ready,
      users: 0,
      viewers: 0,
      isEmpty: false,
      provisional,
      stopped: new AbortController(),
    };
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
    desk.provisional = false;
    const { leave, ...held } = this.#hold(desk);
    if (!desk.viewers++) this.#watchWindows(desk);
    return {
      ...held,
      leave: () => {
        if (!--desk.viewers) this.#unwatchWindows(desk);
        leave();
      },
    };
  }

  #watchWindows(desk: Running) {
    const { clock } = this.#options;
    desk.unwatchWindows = desk.host!.watchWindows?.((areOpen) => {
      clock.clearTimeout(desk.emptyTimer);
      if (areOpen === false)
        desk.emptyTimer = clock.setTimeout(() => this.#setEmpty(desk, true), emptyAfterMs);
      else this.#setEmpty(desk, false);
    });
  }

  #unwatchWindows(desk: Running) {
    desk.unwatchWindows?.();
    desk.unwatchWindows = undefined;
    this.#options.clock.clearTimeout(desk.emptyTimer);
    this.#setEmpty(desk, false);
  }

  #setEmpty(desk: Running, isEmpty: boolean) {
    if (desk.isEmpty === isEmpty) return;
    desk.isEmpty = isEmpty;
    this.#options.changed();
  }

  #hold(desk: Running) {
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
    return this.#use(id, session, act, signal, async () => {
      const { socket, env } = this.#get(id).host!;
      return work({ socket, env: { ...env } });
    });
  }

  get installing() {
    return this.#install?.busy ?? false;
  }

  observation(session: string) {
    const desk = this.#running.get(session);
    return { id: desk?.id, touches: desk?.seenAtTouch ?? 0 };
  }

  async drive<T>(
    session: string,
    act: DeviceAct,
    signal: AbortSignal,
    ask: AskInstall,
    work: (driver: DesktopDriver) => Promise<T>,
    observation = this.observation(session),
  ) {
    signal.throwIfAborted();
    const id = await this.start(session, true);
    const desk = this.#get(id);
    signal = AbortSignal.any([signal, desk.stopped.signal]);
    const driver = (desk.driver ??= new DesktopDriver(desk.host!));
    const install = (this.#install ??= new DesktopInstall(this.#options.dataDir, (line) =>
      this.#options.log(line),
    ));
    return this.#use(
      id,
      session,
      act,
      signal,
      async () => {
        const touches = this.#options.uses.touches(id);
        if (act === "look") {
          const result = await work(driver);
          desk.seenAtTouch = touches;
          return result;
        }
        if (
          act !== "open" &&
          (observation.touches !== touches || (observation.id && observation.id !== id))
        )
          throw new DeviceRefused("The desktop changed. Use desktop_look again.");
        return work(driver);
      },
      async () => {
        const program = await install.program(ask, signal);
        signal.throwIfAborted();
        desk.provisional = false;
        this.#get(id).host!.enableControls?.();
        await driver.ready(program, signal);
      },
    );
  }

  async #use<T>(
    id: string,
    session: string,
    act: DeviceAct,
    signal: AbortSignal,
    work: () => Promise<T>,
    prepare?: () => Promise<void>,
  ) {
    const desk = this.#get(id);
    const { leave } = this.#hold(desk);
    try {
      await prepare?.();
      signal.throwIfAborted();
      this.#get(id);
      const { uses } = this.#options;
      return await (act === "look"
        ? uses.look(id, session, act, work)
        : uses.run(id, session, act, signal, work));
    } finally {
      leave();
      if (desk.provisional && !desk.users && !desk.closing) await this.#end(desk);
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
      desk.stopped.abort();
      const stopped = desk.driver?.close();
      desk.closing = desk.ready
        .then(
          async (host) => {
            await stopped;
            await host.close();
          },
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
    await Promise.all([
      this.#install?.close(),
      ...[...this.#running.values()].map((desk) => this.#end(desk)),
    ]);
  }
}
