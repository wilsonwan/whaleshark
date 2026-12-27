import { applyWindows, type WindowsUpdate } from "./windows";
import { newer, release, Unsigned, type Offer, type releaseFeed } from "./feed";
import { applyImage, Collision, Mismatch, NotStarted, recover, type Handoff } from "./images";
import type { LinuxImage } from "./installation";
import { Unreadable } from "./requests";
import type { UpdateStore } from "./store";

export interface UpdateState {
  revision: number;
  automatic: boolean;
  canDownload: boolean;
  kind:
    | "idle"
    | "checking"
    | "available"
    | "waiting"
    | "downloading"
    | "verifying"
    | "ready"
    | "failed";
  version?: string;
  offerId?: number;
  dismissed?: true;
  received?: number;
  total?: number;
  checked?: number;
  result?: "current" | "available" | "failed";
  reason?: "offline" | "unreadable" | "unsigned" | "checksum" | "exists" | "download" | "start";
  problem?: "storage" | "interrupted";
}

interface Options {
  version: string;
  feed: ReturnType<typeof releaseFeed>;
  store: UpdateStore;
  image?: LinuxImage;
  windows?: WindowsUpdate;
  eligible: () => boolean;
  beforeRestart?: () => Promise<boolean>;
  restart: Handoff["restart"];
}

type Activity = "dictation" | "upload";

const recheckMs = 15_000;

export class Updates {
  private readonly options: Options;
  private readonly pages = new Map<() => boolean, Set<Activity>>();
  private readonly listeners = new Set<(state: UpdateState) => void>();
  private state: UpdateState;
  /** One that an earlier start of the app found has a version alone. */
  private offer?: Offer | Pick<Offer, "version">;
  private next = 0;
  private dismissed?: string;
  private checkAbort?: AbortController;
  private automaticCheck = false;
  private attempt?: AbortController;
  private stopped = false;
  private locked = false;
  private wake?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private starting = true;
  private manualCheckPending = false;
  readonly pending: boolean;

  constructor(options: Options) {
    this.options = options;
    this.state = { revision: 0, automatic: true, canDownload: !!options.image, kind: "idle" };
    this.pending = false;
    try {
      const saved = options.store.start();
      this.state.automatic = saved.automatic;
      this.pending = !!saved.attempt || !!saved.windows;
      if (saved.started !== undefined && saved.started > Date.now())
        options.store.save({ started: Date.now() });
    } catch {
      this.state.problem = "storage";
    }
    this.timer = setTimeout(this.tick, 30000);
  }

  private tick = () => {
    this.timer = undefined;
    if (this.stopped || this.starting) return;
    this.timer = setTimeout(this.tick, 3600000);
    void this.check(true);
  };

  /** Call once the page is there. Returns whether what an earlier start left is settled. */
  async loaded(refresh: () => string | void): Promise<boolean> {
    const { image, windows, store, version } = this.options;
    try {
      if (windows) {
        const local = await windows.local(new AbortController().signal);
        if (this.stopped) return false;
        if (!local) {
          if (this.pending) throw Error();
          return true;
        }
        const result = windows.install.recover(
          store,
          () => this.ready() && this.options.eligible(),
        );
        this.change({
          canDownload: true,
          ...(result === "interrupted" && { problem: "interrupted" as const }),
        });
        void windows.list?.().catch(() => undefined);
      } else if (this.pending && image) {
        const result = await recover(image, store, version, () => this.ready(), refresh);
        if (result !== "installed") this.change({ problem: "interrupted" });
      }
    } catch {
      this.change({ problem: "interrupted" });
      if (
        !this.stopped &&
        windows?.install.token &&
        windows.install.version !== windows.install.initial
      ) {
        this.stop();
        await this.options.restart(windows.install.entry);
      }
    } finally {
      this.starting = false;
      if (this.manualCheckPending) {
        this.manualCheckPending = false;
        void this.check();
      } else this.restore();
      if (!this.timer) this.tick();
    }
    return this.state.problem !== "interrupted";
  }

  private restore() {
    const { store, version } = this.options;
    const found = store.found();
    if (!found || this.stopped || this.state.kind !== "idle") return;
    if (!newer(found.version, version)) return store.keepFound(undefined);
    this.offer = { version: found.version };
    this.offered(this.offer, found.checked);
  }

  private offered(offer: Pick<Offer, "version">, checked: number) {
    this.change({
      kind: "available",
      version: offer.version,
      dismissed: this.hidden(offer),
      offerId: ++this.next,
      checked,
      result: "available",
    });
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.checkAbort?.abort();
    this.cancel();
    this.listeners.clear();
  }

  snapshot() {
    return this.state;
  }

  private change(change: Partial<UpdateState>) {
    this.state = { ...this.state, ...change, revision: this.state.revision + 1 };
    for (const notify of this.listeners) notify(this.state);
  }

  private ready() {
    return !this.stopped && this.pages.size > 0 && [...this.pages.keys()].every((live) => live());
  }

  private busy() {
    return [...this.pages.values()].some((kinds) => kinds.size);
  }

  page(live: () => boolean, notify: (state: UpdateState) => void) {
    const kinds = new Set<Activity>();
    this.pages.set(live, kinds);
    this.listeners.add(notify);
    return {
      detach: () => {
        if (!this.pages.delete(live)) return;
        this.listeners.delete(notify);
        if (!this.locked) this.attempt?.abort("retired");
        this.wake?.();
      },
      busy: (...args: unknown[]) => {
        const [kind, on] = args;
        if (
          !this.pages.has(live) ||
          this.stopped ||
          this.locked ||
          args.length !== 2 ||
          (kind !== "dictation" && kind !== "upload") ||
          typeof on !== "boolean"
        )
          return false;
        if (on) kinds.add(kind);
        else kinds.delete(kind);
        this.wake?.();
        return true;
      },
    };
  }

  automatic(on: boolean) {
    if (this.stopped || this.locked) return;
    if (!on && this.automaticCheck) this.checkAbort?.abort();
    try {
      this.options.store.save({ automatic: on });
      this.change({ automatic: on });
    } catch {
      this.change({ automatic: on, problem: "storage" });
    }
  }

  async check(automatic = false) {
    if (this.stopped || this.checkAbort || this.attempt) return;
    if (this.starting) {
      if (!automatic) this.manualCheckPending = true;
      return;
    }
    const { store, feed, version } = this.options;
    if (automatic) {
      if (!this.state.automatic || this.state.problem === "storage") return;
      try {
        const { started, automatic: enabled } = store.read();
        if (!enabled) return;
        const now = Date.now();
        if (started !== undefined && now - started < 86400000) {
          if (started > now) store.save({ started: now });
          return;
        }
        store.save({ started: now });
      } catch {
        this.change({ problem: "storage" });
        return;
      }
    }
    this.automaticCheck = automatic;
    const abort = (this.checkAbort = new AbortController());
    this.offer = undefined;
    this.change({
      kind: "checking",
      dismissed: undefined,
      result: undefined,
      reason: undefined,
      version: undefined,
      offerId: undefined,
      checked: undefined,
    });
    try {
      const offer = await feed.check(abort.signal);
      abort.signal.throwIfAborted();
      if (offer && newer(offer.version, version)) {
        const checked = Date.now();
        this.offer = offer;
        this.offered(offer, checked);
        store.keepFound({ version: offer.version, checked });
      } else {
        this.change({ kind: "idle", checked: Date.now(), result: "current" });
        store.keepFound(undefined);
      }
    } catch (error) {
      if (abort.signal.aborted) this.change({ kind: "idle" });
      else
        this.change({
          kind: "failed",
          checked: Date.now(),
          result: "failed",
          reason:
            error instanceof Unsigned
              ? "unsigned"
              : error instanceof Unreadable
                ? "unreadable"
                : "offline",
        });
    } finally {
      this.checkAbort = undefined;
      this.automaticCheck = false;
    }
  }

  private hidden(offer: Pick<Offer, "version">): true | undefined {
    return this.dismissed && !newer(offer.version, this.dismissed) ? true : undefined;
  }

  later(version: unknown, offerId: unknown) {
    if (
      this.stopped ||
      this.attempt ||
      !this.offer ||
      this.offer.version !== version ||
      this.state.offerId !== offerId
    )
      return;
    this.dismissed = this.offer.version;
    this.change({ dismissed: true });
  }

  private async quiet(signal: AbortSignal, start?: () => Promise<void>) {
    for (;;) {
      signal.throwIfAborted();
      if (!this.ready()) throw Error();
      if (!this.busy()) return start?.();
      this.change({
        kind: "waiting",
        dismissed: undefined,
        reason: undefined,
        received: undefined,
        total: undefined,
      });
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
    }
  }

  cancel() {
    if (this.locked) return;
    this.attempt?.abort();
    this.wake?.();
  }

  /** The newest release now, or `offer` when it still is, or when that cannot be learned. */
  private async newest(offer: NonNullable<typeof this.offer>, signal: AbortSignal): Promise<Offer> {
    const limited = AbortSignal.any([signal, AbortSignal.timeout(recheckMs)]);
    const found = await this.options.feed.check(limited).catch(() => undefined);
    const known = "digest" in offer ? offer : undefined;
    const newest = found && (!known || newer(found.version, known.version)) ? found : known;
    if (!newest) throw Error();
    this.offer = newest;
    this.change({ version: newest.version, checked: Date.now() });
    signal.throwIfAborted();
    return newest;
  }

  async download(version: unknown, offerId: unknown) {
    const { image, windows, store, feed, restart } = this.options;
    let offer = this.offer;
    if (
      !this.state.canDownload ||
      !offer ||
      this.attempt ||
      this.stopped ||
      this.checkAbort ||
      !release(version) ||
      version !== offer.version ||
      offerId !== this.state.offerId ||
      !Number.isSafeInteger(offerId) ||
      !newer(version, this.options.version)
    )
      return;
    const { signal } = (this.attempt = new AbortController());
    try {
      await this.quiet(signal);
      signal.throwIfAborted();
      this.change({ kind: "downloading", received: 0, reason: undefined, dismissed: undefined });
      const chosen = await this.newest(offer, signal);
      offer = chosen;
      const handoff: Handoff = {
        receive: (receive) =>
          this.quiet(signal, () => {
            this.change({
              kind: "downloading",
              received: 0,
              reason: undefined,
              dismissed: undefined,
            });
            return feed.image(chosen, signal, receive);
          }),
        progress: (received, total) => {
          signal.throwIfAborted();
          this.change({ received, total });
        },
        verifying: () => this.change({ kind: "verifying", received: undefined, total: undefined }),
        quiet: () => this.quiet(signal),
        guard: () => {
          signal.throwIfAborted();
          if (!this.ready() || this.offer !== chosen || !this.options.eligible()) throw Error();
          if (this.busy()) return false;
          this.locked = true;
          return true;
        },
        restart: async (path, token) => {
          if (this.options.beforeRestart && !(await this.options.beforeRestart())) {
            this.attempt?.abort();
            signal.throwIfAborted();
          }
          this.change({ kind: "ready" });
          return token ? restart(path, token) : restart(path);
        },
      };
      if (windows) {
        if (!this.options.eligible()) throw Error();
        await applyWindows(windows, store, chosen, signal, handoff);
      } else if (image)
        await applyImage(image, store, this.options.version, chosen, signal, handoff);
    } catch (error) {
      this.locked = false;
      this.attempt = undefined;
      const cancelled = signal.aborted && signal.reason !== "retired" && this.ready();
      this.change({
        kind: cancelled ? "available" : "failed",
        dismissed: cancelled ? this.hidden(offer) : undefined,
        received: undefined,
        total: undefined,
        offerId: ++this.next,
        reason: cancelled
          ? undefined
          : error instanceof Mismatch
            ? "checksum"
            : error instanceof Collision
              ? "exists"
              : error instanceof NotStarted
                ? "start"
                : "download",
      });
    }
  }
}
