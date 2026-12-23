import type { DatabaseSync } from "node:sqlite";
import {
  serverIdSchema,
  type HubState,
  type MachineIcon,
  type Notification,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import type { Handlers } from "../methods.ts";
import type { PhonesOptions } from "../phones/phones.ts";
import type { SavedSettings } from "../saved-settings/index.ts";
import type { SessionClock } from "../timeline.ts";
import { runsInWsl } from "../wsl.ts";
import type { deliver } from "./courier.ts";
import { Keeper } from "./keeper.ts";
import { Member } from "./member.ts";
import { inWindows, otherHome, staysOn } from "./problems.ts";

type HubHandlers = Pick<
  Handlers,
  "hub.subscribe" | "hub.key" | "hub.admit" | "hub.join" | "hub.remove" | "hub.take" | "hub.follow"
>;

const setting = "hub.computer";

export interface HubOptions {
  id: string;
  db: DatabaseSync;
  dataDir: string;
  uid: number;
  directory: Directory;
  saved: Pick<SavedSettings, "value" | "onKept">;
  clock: SessionClock;
  log: (line: string) => void;
  shown: () => { icon: MachineIcon | undefined };
  displayName: () => string | undefined;
  automationName: (id: string) => string | undefined;
  account: Pick<PhonesOptions, "home" | "program" | "ssh" | "user"> | undefined;
  inWsl?: boolean;
  deliver?: typeof deliver;
}

/**
 * The hub collects the notices of a person's computers for their phones. This computer is the hub
 * or hands its notices to it, as its copy of the setting that names the hub says.
 */
export class Hub {
  readonly #options: HubOptions;
  readonly #inWsl: boolean;
  readonly #closed: string | undefined;
  readonly #member: Member;
  readonly #keeper: Keeper;
  readonly #followers = new Set<(state: HubState) => void>();
  #hub: string | null = null;

  constructor(options: HubOptions) {
    this.#options = options;
    const { id, db, dataDir, uid, directory, clock, log, displayName, account } = options;
    this.#inWsl = options.inWsl ?? runsInWsl();
    this.#closed = this.#inWsl ? inWindows : account ? undefined : otherHome;
    const changed = () => this.#changed();
    this.#keeper = new Keeper({
      db,
      dataDir,
      uid,
      clock,
      log,
      displayName,
      account,
      changed,
      closed: this.#closed,
    });
    this.#member = new Member({
      db,
      dataDir,
      directory,
      clock,
      log,
      changed,
      automationName: options.automationName,
      takeOwn: (notices) => this.#keeper.take(id, notices),
      deliver: options.deliver,
    });
    this.#use();
    options.saved.onKept(setting, () => {
      if (this.#chosen() === this.#hub) return;
      this.#use();
      this.#changed();
    });
  }

  /** Call it once the directory holds every session and automation. */
  start(): void {
    this.#member.start();
  }

  stop(): void {
    this.#member.stop();
    this.#keeper.stop();
  }

  made(notice: Notification): void {
    this.#member.made(notice);
  }

  #chosen(): string | null {
    return serverIdSchema.safeParse(this.#options.saved.value(setting)).data ?? null;
  }

  #use(): void {
    this.#hub = this.#chosen();
    const isHub = this.#hub === this.#options.id;
    this.#keeper.use(isHub);
    this.#member.use(this.#hub, isHub);
  }

  #state(): HubState {
    const stays = staysOn(this.#options.shown().icon, this.#inWsl);
    const { link } = this.#member;
    return {
      hub: this.#hub,
      ...(stays && { stays }),
      ...(this.#closed && { closed: this.#closed }),
      ...(link && { link }),
      ...this.#keeper.state,
    };
  }

  #changed(): void {
    if (!this.#followers.size) return;
    const state = this.#state();
    for (const follower of this.#followers) follower(state);
  }

  readonly handlers: HubHandlers = {
    "hub.subscribe": (_params, call) => {
      const follower = (state: HubState) => call.sendEvent("hub.changed", state);
      call.subscribe("hub", () => this.#followers.delete(follower));
      this.#followers.add(follower);
      return this.#state();
    },
    "hub.key": async ({ hub }) => ({ key: await this.#member.key(hub) }),
    "hub.admit": (params) => this.#keeper.admit(params),
    "hub.join": (params) => {
      this.#member.join(params);
      return {};
    },
    "hub.remove": (params) => {
      this.#keeper.remove(params);
      return {};
    },
    "hub.take": (params) => this.#keeper.takeFrom(params),
    "hub.follow": ({ after }, call) => {
      const { epoch } = this.#keeper;
      const { result, unsubscribe } = this.#keeper.follow(after, {
        notices: (notices) => call.sendEvent("hub.notices", { epoch, notices }),
        gone: () => call.sendEvent("hub.gone", {}),
      });
      call.subscribe("hub-notices", unsubscribe);
      return result;
    },
  };
}
