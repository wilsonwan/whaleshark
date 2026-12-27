import { webhookPort, type GuestAudience, type WebhookStatus } from "@whaleshark/protocol";
import { Host, type Delivery, type HostOptions } from "../../guests/host.ts";
import { localOrigin } from "../../guests/local-way.ts";
import type { Device } from "../../guests/way/device.ts";
import { Outside, type OutsideOptions } from "../../guests/way/outside.ts";
import { wayPlaces } from "../../guests/way/places.ts";
import { waySource } from "../../guests/way/source.ts";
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
  store: OutsideOptions["store"];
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
    this.#outside = new Outside({
      clock,
      log,
      places,
      device,
      store: options.store,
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
    if (!this.#options.isHub()) return { on: false, closed: "Only the hub receives webhooks." };
    const outside = this.#outside.state;
    const problem =
      this.#options.launcher.problem() ??
      (outside.to !== "here" ? this.#options.outside.launcher.problem() : undefined);
    const closed =
      problem
        ?.replace("Guest links", "Webhooks")
        .replace("the page for guests", "the webhook receiver") ??
      (this.#host.problem && "The webhook receiver could not start on this computer.");
    if (!this.#on) {
      outside.is = "off";
      delete outside.text;
    } else if (closed) {
      outside.is = "stopped";
      outside.text = closed;
    } else if (!this.#serving && outside.to === "here") {
      outside.is = "ready";
      outside.text = "It opens when at least one webhook is on.";
    } else if (
      this.#serving &&
      !this.#host.up &&
      (outside.is === "on" || outside.is === "ready" || outside.is === "off")
    ) {
      outside.is = "busy";
      outside.text = "Waiting for the webhook receiver to start.";
    }
    return { on: !closed && this.origin !== undefined, outside, ...(closed && { closed }) };
  }

  get origin(): string | undefined {
    if (!this.#serving || !this.#host.up || !this.#options.isHub()) return undefined;
    if (this.#outside.to !== "here")
      return this.#outside.state.is === "on" ? this.#outside.origin : undefined;
    return localOrigin(this.#host.port as number);
  }

  choose(to: GuestAudience, name?: string) {
    this.#outside.choose(to, name, this.#options.waiting() && !this.#options.launcher.problem());
    this.#on = true;
  }

  async start(): Promise<WebhookStatus> {
    if (!this.#options.isHub()) {
      this.stop();
      return this.state;
    }
    const waiting = this.#options.waiting();
    if (!waiting && this.#serving) this.#rest();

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
