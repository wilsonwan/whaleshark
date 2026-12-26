import type { Entrance } from "../door.ts";
import type { Started } from "../launch.ts";
import { WayRun, type WayRunOptions, type WayNews } from "./run.ts";
import type { WayOrder } from "./wire.ts";

export interface Port {
  readonly isUp: boolean;
  send(order: WayOrder): void;
  prepare(entrance: Entrance): void;
  open(): void;
  shut(): void;
  end(): void;
}

type About = Parameters<WayRunOptions["up"]>[0];

export class Device {
  #run: WayRun | undefined;
  #resumed = false;
  #signingIn = false;
  #about: About | undefined;
  #state: Extract<WayNews, { kind: "state" }> | undefined;
  readonly #users = new Map<boolean, WayRunOptions>();
  #fetching:
    | { controller: AbortController; promise: Promise<string>; users: Set<AbortSignal> }
    | undefined;

  get active() {
    return !!this.#run;
  }
  async fetch(signal: AbortSignal, get: (signal: AbortSignal) => Promise<string>): Promise<string> {
    if (!this.#fetching) {
      const controller = new AbortController();
      this.#fetching = { controller, promise: get(controller.signal), users: new Set() };
    }
    const fetching = this.#fetching;
    fetching.users.add(signal);
    const remove = () => {
      fetching.users.delete(signal);
      if (!fetching.users.size && this.#fetching === fetching) {
        this.#fetching = undefined;
        if (signal.aborted) fetching.controller.abort();
      }
    };
    signal.addEventListener("abort", remove, { once: true });
    try {
      return await fetching.promise;
    } finally {
      signal.removeEventListener("abort", remove);
      remove();
    }
  }

  join(hooks: boolean, options: WayRunOptions, start: () => Omit<Started, "lock">): Port {
    if (this.#users.has(hooks)) throw new Error("This port already has a receiver");
    if (!this.#run) {
      const run = new WayRun({
        clock: options.clock,
        outside: options.outside,
        up: (about) => {
          this.#about = about;
          for (const user of this.#users.values()) user.up(about);
        },
        heard: (news) => this.#heard(news),
        failed: (why, detail) => {
          const users = [...this.#users.values()];
          this.#clear();
          for (const user of users) user.failed(why, detail);
        },
      });
      const started = start();
      this.#run = run;
      run.begin(started);
    }
    const run = this.#run;
    this.#users.set(hooks, options);
    const about = this.#about;
    if (about)
      queueMicrotask(() => {
        if (this.#users.get(hooks) === options) options.up(about);
      });
    const send = (order: WayOrder) => {
      if (this.#users.get(hooks) !== options) return;
      if (order.kind === "resume") {
        if (this.#state) return options.heard(this.#state);
        if (this.#resumed) return;
        this.#resumed = true;
      }
      if (order.kind === "sign-in") {
        if (this.#signingIn) return;
        this.#signingIn = true;
      }
      if (hooks && ["open", "shut", "visit", "look"].includes(order.kind))
        run.send({ ...order, hooks: true });
      else run.send(order);
    };
    return {
      get isUp() {
        return run.isUp;
      },
      send,
      prepare: (entrance) => run.prepare(entrance, hooks),
      open: () => run.open(hooks),
      shut: () => run.shut(hooks),
      end: () => {
        if (this.#users.get(hooks) !== options) return;
        run.shut(hooks);
        if (this.#users.size > 1 && run.isUp) send({ kind: "shut" });
        this.#users.delete(hooks);
        if (!this.#users.size) this.#clear();
      },
    };
  }

  #clear() {
    this.#run?.end();
    this.#run = undefined;
    this.#about = undefined;
    this.#state = undefined;
    this.#resumed = false;
    this.#signingIn = false;
    this.#users.clear();
  }

  #heard(news: WayNews) {
    if (news.kind === "shut" && news.why === "asked") return;
    if (news.kind === "state" || news.kind === "signed-out") {
      if (news.kind === "state") {
        this.#state = news;
        this.#signingIn = false;
      }
      for (const user of this.#users.values()) user.heard(news);
    } else this.#users.get(news.hooks === true)?.heard(news);
  }
}
