import { webhookPort, type GuestAudience, type WebhookStatus } from "@whaleshark/protocol";
import { Host, type Delivery, type HostOptions } from "../../guests/host.ts";
import { localOrigin } from "../../guests/local-way.ts";
import type { Device } from "../../guests/way/device.ts";
import { Outside } from "../../guests/way/outside.ts";
import { wayPlaces } from "../../guests/way/places.ts";
import { waySource } from "../../guests/way/source.ts";
import type { OutsideChoice } from "../../guests/way/store.ts";
import type { GuestsOptions } from "../../guests/index.ts";

export type { Delivery };

export interface WebhookWayOptions extends Pick<
  GuestsOptions,
  "launcher" | "outside" | "clock" | "home" | "dataDir" | "log"
> {
  device: Device;
  receive: NonNullable<HostOptions["receive"]>;
  waiting: () => boolean;
  isHub: () => boolean;
  changed: () => void;
  choice?: Pick<OutsideChoice, "to" | "name">;
  localPort?: number;
}

export class WebhookWay {
  readonly #options: WebhookWayOptions;
  readonly #host: Host;
  readonly #outside: Outside;
  #on = false;
  #serving = false;
  constructor(options: WebhookWayOptions) {
    this.#options = options;
    const { clock, launcher, home, log, changed, device, receive } = options;
    this.#host = new Host({
      clock,
      launcher,
      home,
      log,
      receive: (delivery) =>
        this.#serving && options.isHub() && options.waiting()
          ? receive(delivery)
          : Promise.resolve({ status: 503 }),
      port: () => options.localPort ?? webhookPort,
      listening: () => {},
      up: () => this.#outside.want(),
      answered: () => {},
      changed: () => {
        this.#outside.page(this.#host.up);
        changed();
      },
    });
    const places = wayPlaces(options.dataDir);
    let choice: OutsideChoice = {
      to: "here",
      name: null,
      ...options.choice,
      port: webhookPort,
      isLeaving: false,
    };
    const store = {
      get choice() {
        return choice;
      },
      change(values: Partial<OutsideChoice>) {
        choice = { ...choice, ...values };
      },
    };
    this.#outside = new Outside({
      clock,
      log,
      places,
      device,
      store,
      hooks: true,
      source: waySource(places.programs),
      ...options.outside,
      entrance: (audience) => this.#host.entrance(audience),
      expect: (secret) => this.#host.send({ kind: "number", ...secret }),
      takeTurnedAway: () => this.#host.takeTurnedAway(),
      moved: changed,
      turned: changed,
      changed,
    });
  }

  get state(): WebhookStatus {
    if (!this.#options.isHub()) return { on: false, closed: "Only the hub can receive webhooks." };
    const outside = this.#outside.state;
    if (!this.#on) {
      outside.is = "off";
      delete outside.text;
    }
    return {
      on: this.#on,
      outside,
      ...(this.#host.problem && {
        closed: "The webhook receiver could not start on this computer.",
      }),
    };
  }

  get origin(): string | undefined {
    if (!this.#host.up || !this.#options.isHub()) return undefined;
    if (this.#outside.to !== "here")
      return this.#outside.state.is === "on" ? this.#outside.origin : undefined;
    return localOrigin(this.#host.port as number);
  }

  /** Call again when the set of enabled webhooks changes. Pass an audience for a person's choice. */
  async start(to?: GuestAudience, name?: string): Promise<WebhookStatus> {
    if (!this.#options.isHub()) {
      this.stop();
      return this.state;
    }
    const waiting = this.#options.waiting();
    if (!waiting && this.#serving) {
      this.#rest();
    }
    if (to !== undefined) this.#outside.choose(to, name, waiting);
    this.#on = true;
    if (waiting) {
      this.#serving = true;
      await this.#host.ready();
    }
    return this.state;
  }

  #rest() {
    this.#serving = false;
    this.#outside.stop();
    this.#host.end();
    this.#outside.page(false);
  }

  stop() {
    this.#on = false;
    this.#rest();
  }
}
