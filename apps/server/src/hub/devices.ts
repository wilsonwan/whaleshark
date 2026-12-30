import type { DatabaseSync } from "node:sqlite";
import {
  hubDeviceListSchema,
  deviceReportSchema,
  errorCode,
  maxPhones,
  type HubDeviceList,
  type DeviceReport,
  type ListedComputer,
  type ParsedParams,
  type Result,
  type hubDeviceMethods,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Call, Handlers } from "../methods.ts";
import type { Phones } from "../phones/phones.ts";
import type { SessionClock } from "../timeline.ts";
import { deliver, type WayToHub } from "./courier.ts";

const intervalMs = 3000;

interface Options {
  deliver?: typeof deliver;
  id: string;
  db: DatabaseSync;
  clock: SessionClock;
  phones: Phones | undefined;
  current: () => ListedComputer | null;
  way: () => WayToHub | undefined;
}

function refuse(message: string): never {
  throw new MethodError(errorCode.notAllowed, message);
}

export class HubDevices {
  readonly #options: Options;
  readonly #previews = new WeakMap<
    Call["transfers"],
    { hub: string; caller: string | undefined; keys: Set<string> }
  >();
  readonly #waiting = new Map<string, () => void>();
  #chosen: string | null = null;
  #enabled: string | null = null;
  #sendingOff = false;
  #cleanup: string | null = null;
  #timer: unknown;
  #retryMs = intervalMs;
  #running: AbortController | undefined;
  #complete = false;
  #applied = 0;
  #elsewhere: string[] = [];
  #problem: string | undefined;

  constructor(options: Options) {
    this.#options = options;
    const { db, phones } = options;
    db.exec(`
      CREATE TABLE IF NOT EXISTS hub_device_lists(hub TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_device_switch(singleton INTEGER PRIMARY KEY,hub TEXT NOT NULL, enabled INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_device_lines(id TEXT PRIMARY KEY,hub TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_device_reports(line TEXT PRIMARY KEY,report TEXT NOT NULL);
    `);
    const row = db.prepare("SELECT * FROM hub_device_switch").get();
    if (row?.enabled) this.#enabled = String(row.hub);
    this.#sendingOff = row?.enabled === 0;
    if (phones) {
      phones.grantedByHub = () => {
        const hub = this.#chosen === options.id ? options.id : this.#enabled;
        return new Map(
          hub ? this.#list(hub).devices.map(({ key, device }) => [key, device] as const) : [],
        );
      };
      phones.removedByHub = (key) => {
        const hub = this.#chosen === options.id ? options.id : this.#enabled;
        return !!hub && this.#list(hub).removed.some((r) => r.key === key);
      };
    }
  }

  get #phones() {
    return this.#options.phones ?? refuse("This computer cannot let devices in.");
  }

  #list(hub: string): HubDeviceList {
    const row = this.#options.db
      .prepare("SELECT snapshot FROM hub_device_lists WHERE hub=?")
      .get(hub);
    return row
      ? hubDeviceListSchema.parse(JSON.parse(String(row.snapshot)))
      : { hub, seq: 0, devices: [], removed: [] };
  }

  #save(list: HubDeviceList) {
    this.#options.db
      .prepare("INSERT OR REPLACE INTO hub_device_lists VALUES (?,?)")
      .run(list.hub, JSON.stringify(list));
    this.#options.phones?.hubChanged();
    if (this.#options.id === list.hub) this.#wake();
  }

  #own() {
    if (this.#chosen !== this.#options.id) refuse("This computer is not the hub.");
    return this.#list(this.#chosen);
  }

  #caller(phone: string | undefined) {
    return (
      this.#phones.list().phones.find((p) => p.id === phone)?.key ??
      refuse("Connect with a device that Whaleshark let in here.")
    );
  }

  #letIn(hub: string, device: ParsedParams<"hub.approveDevice">) {
    const result = this.#phones.letIn(device, (id) =>
      this.#options.db.prepare("INSERT INTO hub_device_lines VALUES (?,?)").run(id, hub),
    );
    if (result.state === "failed") refuse(result.message);
  }

  #approve(device: ParsedParams<"hub.approveDevice">, phone: string | undefined) {
    const list = this.#own();
    this.#caller(phone);
    list.devices = list.devices.filter((d) => d.key !== device.key);
    if (list.devices.length >= maxPhones) refuse("Remove a device from the hub first.");
    this.#letIn(list.hub, device);
    list.devices.push({ ...device, at: this.#options.clock.now() });
    list.removed = list.removed.filter((r) => r.key !== device.key);
    list.seq++;
    this.#save(list);
    return { seq: list.seq };
  }

  async #remove(key: string) {
    const list = this.#own();
    const phones = this.#phones;
    const seq = ++list.seq;
    list.devices = list.devices.filter((d) => d.key !== key);
    list.removed = list.removed.filter((r) => r.key !== key);
    list.removed.push({ key, seq });
    this.#save(list);
    return { seq, keyElsewhere: (await phones.removeKeys([key])).includes(key) };
  }

  #reports() {
    const rows = this.#options.db
      .prepare("SELECT computer, report FROM hub_members LEFT JOIN hub_device_reports USING(line)")
      .all();
    return rows.map((row) => {
      const computer = String(row.computer);
      if (row.report === null)
        return {
          computer,
          on: null,
          applied: 0,
          elsewhere: [],
          description: null,
          problem: undefined,
        };
      return { computer, ...deviceReportSchema.parse(JSON.parse(String(row.report))) };
    });
  }

  async report(line: string, computer: string, report: DeviceReport) {
    const list = this.#own();
    if (report.description && report.description.id !== computer)
      refuse("The description must be this computer's own.");
    const db = this.#options.db;
    const previous = db.prepare("SELECT report FROM hub_device_reports WHERE line=?").get(line);
    if (report.on && !report.description && previous)
      report.description = deviceReportSchema.parse(
        JSON.parse(String(previous.report)),
      ).description;
    const text = JSON.stringify({ ...report, applied: Math.min(report.applied, list.seq) });
    if (text !== previous?.report)
      db.prepare("INSERT OR REPLACE INTO hub_device_reports VALUES (?,?)").run(line, text);
    this.#waiting.get(line)?.();
    if (!report.wait || !report.on || report.applied !== list.seq) return list;
    const { clock } = this.#options;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clock.clearTimeout(timer);
        this.#waiting.delete(line);
        resolve();
      };
      const timer = clock.setTimeout(finish, 25000);
      this.#waiting.set(line, finish);
    });
    return this.#chosen === this.#options.id ? this.#own() : undefined;
  }

  #wake() {
    for (const finish of this.#waiting.values()) finish();
  }

  forgetRemoved() {
    this.#wake();
    this.#options.db.exec(
      "DELETE FROM hub_device_reports WHERE line NOT IN (SELECT line FROM hub_members)",
    );
  }

  #marked() {
    const rows = this.#options.db.prepare("SELECT * FROM hub_device_lines").all();
    if (!rows.length || !this.#options.phones) return [];
    const phones = this.#phones.list().phones;
    return rows.flatMap((row) => {
      const phone = phones.find((p) => p.id === row.id);
      if (!phone?.key) {
        this.#options.db.prepare("DELETE FROM hub_device_lines WHERE id=?").run(row.id!);
        return [];
      }
      return [
        {
          id: phone.id,
          hub: String(row.hub),
          key: phone.key,
          name: phone.name,
          connected: phone.connected,
        },
      ];
    });
  }

  warning(phone: string) {
    const affected = this.#marked();
    if (!affected.some((line) => line.id === phone)) return undefined;
    return `Changing the hub would disconnect this device. Choose which devices to keep first: ${affected.map((line) => line.name).join(", ")}.`;
  }

  #status(): Result<"hub.devices"> {
    const own = this.#chosen === this.#options.id;
    return {
      enabledFor: this.#enabled,
      affected: this.#marked().map(({ key, name, connected }) => ({ key, name, connected })),
      ...(own && { list: this.#own() }),
      computers: own
        ? this.#reports().map(({ computer, on, applied, elsewhere, problem }) => ({
            computer,
            on,
            applied,
            elsewhere,
            problem,
          }))
        : [],
      problem: this.#problem,
    };
  }

  async #clean(hub: string, keep: string[] = [], active: HubDeviceList["devices"] = []) {
    const lines = this.#marked().filter(
      (line) => line.hub === hub && !active.some((d) => d.key === line.key),
    );
    await Promise.all(
      lines.map(async (line) => {
        if (!keep.includes(line.key)) await this.#phones.remove({ id: line.id });
        this.#options.db.prepare("DELETE FROM hub_device_lines WHERE id=?").run(line.id);
      }),
    );
  }

  async #switch({ hub, on, keep }: ParsedParams<"hub.switchDevices">, call: Call) {
    const lines = this.#marked().filter((line) => line.hub === hub);
    const affected = lines.map(({ key, name, connected }) => ({ key, name, connected }));
    if (on) {
      if (hub !== this.#chosen || !this.#options.way() || !this.#options.phones)
        refuse("Join this hub on this computer first.");
      if (this.#enabled !== hub) this.#set(hub, true);
    } else {
      const preview = this.#previews.get(call.transfers);
      if (keep && preview?.hub === hub && lines.some(({ key }) => !preview.keys.has(key)))
        refuse("The devices changed. Try again.");
      const caller = lines.find((line) => line.id === call.phone);
      const dropsCaller = caller && !keep?.includes(caller.key);
      if (affected.length && (!keep || (dropsCaller && preview?.caller !== caller.id))) {
        this.#previews.set(call.transfers, {
          hub,
          caller: caller?.id,
          keys: new Set(lines.map(({ key }) => key)),
        });
        return { affected, done: false };
      }
      this.#previews.delete(call.transfers);
      if (this.#enabled === hub) this.#set(hub, false);
      await this.#clean(hub, keep);
    }
    return { done: true, affected };
  }

  #set(hub: string, on: boolean) {
    this.#options.db
      .prepare("INSERT OR REPLACE INTO hub_device_switch VALUES (1,?,?)")
      .run(hub, Number(on));
    this.#cleanup = null;
    this.#enabled = on ? hub : null;
    this.#options.phones?.hubChanged();
    this.#sendingOff = !on;
    this.#complete = false;
    this.#applied = 0;
    this.#elsewhere = [];
    this.#problem = undefined;
    this.joined();
  }

  get reporting() {
    return this.#enabled !== null || this.#sendingOff;
  }

  use(hub: string | null) {
    this.stop();
    this.#cleanup = null;
    this.#chosen = hub;
    this.#problem = undefined;
    const { db, id } = this.#options;
    const row = db.prepare("SELECT hub FROM hub_device_switch").get();
    if (row && row.hub !== hub) {
      this.#enabled = null;
      this.#sendingOff = false;
      db.exec("DELETE FROM hub_device_switch");
    }
    this.forgetRemoved();
    if (hub !== id) {
      db.exec("DELETE FROM hub_device_reports");
      const list = this.#list(id);
      if (list.devices.length) {
        list.devices = [];
        list.seq++;
        this.#save(list);
      }
    }
    for (const entry of db.prepare("SELECT DISTINCT hub FROM hub_device_lines").all()) {
      if (entry.hub !== this.#enabled && !(hub === id && entry.hub === id))
        void this.#clean(String(entry.hub)).catch((error: unknown) => this.#failed(error));
    }
    this.#options.phones?.hubChanged();
    this.joined();
  }

  #failed(error: unknown) {
    this.#problem =
      error instanceof Error ? error.message.slice(0, 1000) : "Could not update the devices.";
  }

  stop() {
    this.#wake();
    this.#options.clock.clearTimeout(this.#timer);
    this.#running?.abort();
    this.#running = undefined;
  }

  joined() {
    this.stop();
    this.#retryMs = intervalMs;
    if (this.reporting || this.#cleanup) this.#schedule(0);
  }

  #schedule(ms: number) {
    this.#timer = this.#options.clock.setTimeout(() => {
      const running = new AbortController();
      this.#running = running;
      let next = intervalMs;
      void this.#exchange(running.signal)
        .then(() => {
          if (!running.signal.aborted) this.#retryMs = intervalMs;
        })
        .catch((error: unknown) => {
          if (running.signal.aborted) return;
          this.#failed(error);
          next = this.#retryMs;
          this.#retryMs = Math.min(2 * next, 60_000);
        })
        .finally(() => {
          if (!running.signal.aborted && (this.reporting || this.#cleanup)) this.#schedule(next);
        });
    }, ms);
  }

  async #retryCleanup(signal: AbortSignal) {
    if (this.#cleanup) await this.#clean(this.#cleanup);
    if (!signal.aborted) {
      this.#cleanup = null;
      this.#problem = undefined;
    }
  }

  async #exchange(signal: AbortSignal) {
    if (this.#cleanup) return this.#retryCleanup(signal);
    const way = this.#options.way();
    if (!way) return;
    let received: HubDeviceList | undefined;
    const on = this.#enabled !== null;
    const state = await (this.#options.deliver ?? deliver)(
      {
        ...way,
        devices: (list) => {
          received = list;
        },
      },
      [],
      signal,
      {
        on,
        wait: this.#complete && !this.#problem,
        applied: this.#applied,
        elsewhere: this.#elsewhere,
        description: on ? this.#options.current() : null,
        problem: this.#problem,
      },
    );
    if (signal.aborted) return;
    if (state === "gone" || state === "refused" || (!on && received)) {
      this.#options.db.exec("DELETE FROM hub_device_switch");
      this.#cleanup = this.#enabled;
      this.#enabled = null;
      this.#options.phones?.hubChanged();
      this.#sendingOff = false;
      return this.#retryCleanup(signal);
    }
    if (!received) refuse("The hub has not sent its devices.");
    await this.#apply(received, signal);
  }

  async #apply(list: HubDeviceList, signal: AbortSignal) {
    const { hub, seq } = list;
    if (signal.aborted || hub !== this.#enabled) return;
    const highest = this.#list(hub);
    if (seq < highest.seq) refuse("The hub sent an older device list.");
    this.#problem = undefined;
    if (this.#complete && this.#applied === seq) return;
    this.#complete = false;
    if (seq > highest.seq) this.#save(list);
    const { removed, devices } = seq === highest.seq ? highest : list;
    const elsewhere = await this.#phones.removeKeys(removed.map(({ key }) => key));
    if (signal.aborted) return;
    await this.#clean(hub, [], devices);
    if (signal.aborted) return;
    this.#elsewhere = elsewhere;
    this.#applied = seq;
    for (const device of devices) this.#letIn(hub, device);
    this.#complete = true;
  }

  readonly handlers: Pick<Handlers, keyof typeof hubDeviceMethods> = {
    "hub.devices": () => this.#status(),
    "hub.switchDevices": (params, call) => this.#switch(params, call),
    "hub.approveDevice": (params, call) => this.#approve(params, call.phone),
    "hub.removeDevice": ({ key }) => this.#remove(key),
    "hub.deviceComputers": (_, call) => {
      const list = this.#own();
      const key = this.#caller(call.phone);
      if (!list.devices.some((d) => d.key === key)) refuse("Approve this device on the hub first.");
      return {
        computers: this.#reports().flatMap((r) => (r.on && r.description ? [r.description] : [])),
      };
    },
  };
}
