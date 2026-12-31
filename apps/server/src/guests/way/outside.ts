import { folderMode, fileMode } from "../../private-files.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  webhookPort,
  errorCode,
  type GuestAudience,
  type GuestsOutside,
} from "@whaleshark/protocol";
import { isSystemError } from "../../exit.ts";
import { MethodError } from "../../method-error.ts";
import type { SessionClock } from "../../timeline.ts";
import type { Entrance } from "../door.ts";
import type { WayLauncher } from "./launch.ts";
import {
  askOutside,
  newSecret,
  originOf,
  proofEveryMs,
  Prover,
  type AskOutside,
  type Secret,
} from "./proof.ts";
import { holdsDevice, type WayPlaces } from "./places.ts";
import { Device, type Port } from "./device.ts";
import type { WayEnd, WayNews } from "./run.ts";
import type { WaySource } from "./source.ts";
import type { OutsideStore } from "./store.ts";
import {
  lastEnds,
  shutSteps,
  shutStops,
  soonOld,
  soonSignedOut,
  takenText,
  texts,
} from "./texts.ts";
import type { OutsideAudience, WayAnswer } from "./wire.ts";

const dayMs = 24 * 60 * 60_000;
/** The program itself lets nobody but the person's network in once it is so old. */
export const oldAfterMs = 90 * dayMs;
const soonMs = 14 * dayMs;
export const slowCertificateMs = 2 * 60_000;
/** How long the page for guests may be gone before nobody is let in any more. */
export const noPageMs = 60_000;
/** How often it looks whether a person took a step at Tailscale. */
export const stepEveryMs = 30_000;
const readyMs = 20_000;
const leaveMs = 60_000;
const crowdLookMs = 60_000;
const crowdStaysMs = 10 * 60_000;
export const crowdOfStrangers = 200;
export const pauses = [1000, 5000, 30_000, 2 * 60_000, 10 * 60_000];
/** A program that let guests in for so long starts over with the shortest pause. */
const steadyMs = 10 * 60_000;

export interface OutsideOptions {
  device?: Device;
  hooks?: boolean;
  store: Pick<OutsideStore, "choice" | "change">;
  source: WaySource;
  launcher: WayLauncher;
  clock: SessionClock;
  log: (line: string) => void;
  places: Pick<WayPlaces, "own" | "proof">;
  entrance: (audience: OutsideAudience) => Entrance;
  /** Tells the page for guests the word it has to answer with. */
  expect: (secret: Secret) => void;
  /** How many strangers were turned away since the last time. */
  takeTurnedAway: () => number;
  ask?: AskOutside;
  /** The address of the links is another one now, or there is none any more. */
  moved: () => void;
  /** People outside are let in now, or not any more. */
  turned: (isOpen: boolean) => void;
  changed: () => void;
}

function hookText(text: string | undefined) {
  switch (text) {
    case texts.confirm:
    case texts.otherName:
      return "Webhooks will have this name. Once it gets a certificate, the name stays in public lists. Continue only if anyone may read it.";
    case texts.ready:
      return "It opens when at least one webhook is on.";
    case texts.checking:
      return "Checking that deliveries reach this webhook receiver.";
    case texts.noPage:
      return "Waiting for the webhook receiver to start.";
    default:
      return text;
  }
}

type Shown = Pick<GuestsOutside, "is" | "text" | "link" | "confirm">;
type State = Extract<WayAnswer, { kind: "state" }>;

/**
 * Lets people outside of this computer in to the page for guests, as a person chose it. It keeps
 * the program that does so running while it is wanted, and lets nobody in before each part is proven.
 */
export class Outside {
  readonly #options: OutsideOptions;
  readonly device: Device;
  #wanted = false;
  /** Whether the page for guests works now. */
  #hasPage = false;
  /** Whether a person asked to sign in. It never happens by itself. */
  #signingIn = false;
  #leaving = false;
  #run: Port | undefined;
  #fetching: AbortController | undefined;
  #state: State | undefined;
  #built = 0;
  /** The number of the last order to open. */
  #opens = 0;
  #opening = false;
  #openedAt: number | undefined;
  #prover: Prover | undefined;
  #reaches: boolean | undefined;
  #crowdUntil = 0;
  #failures = 0;
  #shown: Shown = { is: "off" };
  #startTimer: unknown;
  #leaveTimer: unknown;
  #stepTimer: unknown;
  #proofTimer: unknown;
  #pageTimer: unknown;
  #crowdTimer: unknown;
  readonly #waiting = new Set<() => void>();

  constructor(options: OutsideOptions) {
    this.#options = options;
    this.device = options.device ?? new Device();
    this.#shown = this.#resting;
  }

  get to(): GuestAudience {
    return this.#options.store.choice.to;
  }

  /** The address of the page for people outside, once a person agreed to its name. */
  get origin(): string | undefined {
    const { to, name, port } = this.#options.store.choice;
    return to === "here" || name === null ? undefined : originOf({ name, port });
  }

  /** Why nobody outside can be served now, or undefined. */
  get problem(): string | undefined {
    if (this.to === "here" || this.#shown.is === "on" || this.#shown.is === "ready")
      return undefined;
    return this.#shown.text;
  }

  get state(): GuestsOutside {
    const { to, name } = this.#options.store.choice;
    const text = this.#options.hooks ? hookText(this.#shown.text) : this.#shown.text;
    return {
      to,
      ...this.#shown,
      ...(text && { text }),
      ...(to !== "here" && name !== null && { name }),
      notes: this.#notes,
      signedIn: this.#hasDevice,
    };
  }

  get #notes(): GuestsOutside["notes"] {
    if (this.#shown.is !== "on") return [];
    const now = this.#options.clock.now();
    const days = (until: number) => Math.max(1, Math.ceil((until - now) / dayMs));
    const old = this.#built + oldAfterMs;
    const until = this.#state?.until ?? 0;
    const toKnow = [
      this.to === "anyone" && this.#reaches === false ? texts.unreachable : undefined,
      this.to === "anyone" && now < this.#crowdUntil ? texts.crowd : undefined,
    ];
    const toDo = [
      this.to === "anyone" && old - now < soonMs ? soonOld(days(old)) : undefined,
      this.to === "network" && old < now ? texts.oldForNetwork : undefined,
      until && until - now < soonMs ? soonSignedOut(days(until)) : undefined,
    ];
    return [
      ...toKnow.flatMap((text) => (text === undefined ? [] : [{ text, act: false }])),
      ...toDo.flatMap((text) => (text === undefined ? [] : [{ text, act: true }])),
    ];
  }

  get #hasDevice(): boolean {
    const state = this.#state?.state;
    return state !== "signed-out" && state !== "sign-in" && holdsDevice(this.#options.places.own);
  }

  get #resting(): Shown {
    return this.to === "here" ? { is: "off" } : { is: "ready", text: texts.ready };
  }

  /** Changes whom it lets in, as a person said. Throws when `name` is not what it has to be. */
  choose(to: GuestAudience, name?: string, active = true): void {
    const { store } = this.#options;
    const before = store.choice;
    if (this.#leaving && to !== "here") throw new MethodError(errorCode.conflict, texts.leaving);
    if (to === "here") {
      store.change({ to });
      this.rest();
      if (before.to !== "here") this.#options.moved();
      return;
    }
    if (name !== undefined && (name !== this.#shown.confirm || to !== before.to))
      throw new MethodError(errorCode.conflict, texts.otherNameAsked);
    if (before.isLeaving && !this.#forget()) throw new MethodError(errorCode.failed, texts.notLeft);
    if (to !== before.to) this.#close();
    store.change({
      to,
      ...(name !== undefined && { name, port: this.#options.hooks ? webhookPort : 443 }),
    });
    if (to !== before.to || name !== undefined) this.#options.moved();
    if (active) this.lookAgain();
    else {
      this.rest();
      this.#signingIn = true;
    }
  }

  /** Tries at once what waits or stopped, as a person asked for it. */
  lookAgain(): void {
    if (this.to === "here" || this.#leaving) return;
    this.#signingIn = this.#openedAt === undefined;
    this.#failures = 0;
    this.#wanted = true;
    if (!this.#run?.isUp) {
      if (!this.#run && !this.#fetching) void this.#start();
    } else if (this.#openedAt !== undefined) this.#prove();
    else if (this.#state) this.#follow(this.#state);
  }

  /** Lets people in as soon as everything is right, and goes on until `rest`. */
  want(): void {
    if (this.to === "here" || this.#leaving) return;
    this.#wanted = true;
    if (this.#run || this.#fetching || this.#shown.is !== "ready") return;
    this.#failures = 0;
    void this.#start();
  }

  /** Lets nobody in and ends the program. The device stays signed in. */
  rest(): void {
    if (this.#leaving) return;
    this.#wanted = false;
    this.#signingIn = false;
    this.#end();
    this.#show(this.#resting);
  }

  /** Goes on with a sign-out that the end of the server interrupted. */
  begin(): void {
    if (this.#options.store.choice.isLeaving) this.leave();
  }

  /** Ends everything. A sign-out that is under way goes on after the next start. */
  stop(): void {
    this.#leaving = false;
    this.#options.clock.clearTimeout(this.#leaveTimer);
    this.rest();
  }

  /** Signs the device out of the person's network, and forgets its key in any case. */
  leave(): void {
    if (this.#leaving) return;
    const { source, launcher, store, clock, moved } = this.#options;
    const run = this.#run?.isUp ? this.#run : undefined;
    const isNew = this.to !== "here";
    store.change({ to: "here", name: null, isLeaving: true });
    if (!run) this.rest();
    if (isNew) moved();
    if (!run && !this.device.active && !holdsDevice(this.#options.places.own))
      return this.#left(true);
    this.#leaving = true;
    this.#close();
    this.#show({ is: "busy", text: texts.leaving });
    this.#leaveTimer = clock.setTimeout(() => this.#left(false), leaveMs);
    if (run) return run.send({ kind: "sign-out" });
    const program = launcher.problem() ? undefined : source.path();
    if (program === undefined) this.#left(false);
    else this.#launch(program);
  }

  #left(told: boolean): void {
    this.#leaving = false;
    this.#options.clock.clearTimeout(this.#leaveTimer);
    this.#end();
    const isForgotten = this.#forget();
    this.#show({ is: "off", text: told && isForgotten ? texts.left : texts.notLeft });
  }

  /** Deletes the device's key. Where that fails, the sign-out goes on after the next start. */
  #forget(): boolean {
    const { places, store, log } = this.#options;
    try {
      rmSync(places.own, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      log(
        `Could not delete the folder of the way for guests: ${isSystemError(error) ? error.code : String(error)}`,
      );
      return false;
    }
    store.change({ isLeaving: false });
    return true;
  }

  /** Resolves once people outside are let in, or with why they are not. */
  async ready(): Promise<string | undefined> {
    if (this.to === "here") return undefined;
    this.want();
    const until = this.#options.clock.now() + readyMs;
    while (this.#shown.is === "busy" && this.#options.clock.now() < until)
      await new Promise<void>((resolve) => {
        const go = () => {
          this.#options.clock.clearTimeout(timer);
          this.#waiting.delete(go);
          resolve();
        };
        const timer = this.#options.clock.setTimeout(go, until - this.#options.clock.now());
        this.#waiting.add(go);
      });
    return this.problem;
  }

  /** Call it whenever the page for guests began to work or stopped. */
  page(works: boolean): void {
    if (works === this.#hasPage) return;
    this.#hasPage = works;
    const { clock } = this.#options;
    clock.clearTimeout(this.#pageTimer);
    if (works) {
      if (this.#openedAt !== undefined) this.#prove();
      else if (this.#state && !this.#opening) this.#follow(this.#state);
      return;
    }
    this.#prover?.stop();
    if (this.#run)
      this.#pageTimer = clock.setTimeout(() => {
        if (this.#openedAt === undefined && !this.#opening) return;
        this.#shut();
        this.#show({ is: "busy", text: texts.noPage });
      }, noPageMs);
  }

  #show(shown: Shown): void {
    this.#shown = shown;
    this.#options.changed();
    for (const go of this.#waiting) go();
  }

  async #start(): Promise<void> {
    const { source, launcher, clock, log } = this.#options;
    clock.clearTimeout(this.#startTimer);
    const problem = launcher.problem() ?? source.problem();
    if (problem) return this.#show({ is: "stopped", text: problem });
    let program = source.path();
    if (program === undefined) {
      const fetching = new AbortController();
      this.#fetching = fetching;
      this.#show({ is: "busy", text: texts.fetching });
      try {
        program = await this.device.fetch(fetching.signal, (signal) => source.fetch(signal));
      } catch (error) {
        if (fetching.signal.aborted) return;
        log(`Could not fetch the way for guests: ${String(error)}`);
      }
      if (fetching.signal.aborted) return;
      this.#fetching = undefined;
      if (program === undefined) return this.#show({ is: "stopped", text: texts.notFetched });
    }
    this.#show({ is: "busy", text: texts.starting });
    this.#launch(program);
  }

  #launch(program: string): void {
    const { launcher, clock, places, log } = this.#options;
    try {
      const run: Port = this.device.join(
        !!this.#options.hooks,
        {
          clock,
          outside: places.proof,
          up: ({ built, moved }) => {
            this.#built = built;
            if (this.#leaving) return run.send({ kind: "sign-out" });
            if (moved && !this.#signingIn) return this.#halt({ is: "stopped", text: texts.copied });
            this.#show({ is: "busy", text: texts.connecting });
            run.send({ kind: "resume" });
          },
          heard: (news) => {
            if (this.#run === run) this.#heard(news);
          },
          failed: (why, detail) => {
            if (this.#run !== run) return;
            log(`The way for guests ended: ${why} (${detail})`);
            if (!this.#leaving) return this.#failed(why);
            if (why !== "taken") return this.#left(false);
            this.#end();
            this.#startTimer = clock.setTimeout(() => this.#launch(program), pauses[0] as number);
          },
        },
        () => {
          mkdirSync(places.proof, { recursive: true, mode: folderMode(places.proof) });
          writeFileSync(join(places.proof, "secret"), "", {
            mode: fileMode(join(places.proof, "secret")),
          });
          return launcher.start(program, places.own);
        },
      );
      this.#run = run;
    } catch (error) {
      log(`Could not start the way for guests: ${String(error)}`);
      if (this.#leaving) this.#left(false);
      else this.#failed("start");
    }
  }

  #failed(why: WayEnd | "wrong"): void {
    const { clock, log } = this.#options;
    if (why === "wrong") log("The way for guests was closed: its proof failed");
    const lasted = this.#openedAt === undefined ? 0 : clock.now() - this.#openedAt;
    this.#end();
    const last = why === "wrong" ? undefined : lastEnds[why];
    if (last) return this.#show({ is: "stopped", text: last });
    if (lasted >= steadyMs) this.#failures = 0;
    const pause = pauses[this.#failures++];
    if (pause === undefined)
      return this.#show({ is: "stopped", text: why === "taken" ? takenText : texts.tooOften });
    this.#show({ is: "busy", text: why === "wrong" ? texts.notRight : texts.again });
    this.#startTimer = clock.setTimeout(
      () => {
        if (this.#wanted) void this.#start();
      },
      why === "names" ? 0 : pause,
    );
  }

  /** Ends the program, and goes on only when a person asks for it. */
  #halt(shown: Shown): void {
    this.#end();
    this.#show(shown);
  }

  #end(): void {
    const { clock } = this.#options;
    this.#fetching?.abort();
    this.#fetching = undefined;
    this.#close();
    clock.clearTimeout(this.#startTimer);
    clock.clearTimeout(this.#pageTimer);
    this.#state = undefined;
    const run = this.#run;
    this.#run = undefined;
    run?.end();
  }

  /** Lets nobody in from now on. */
  #close(): void {
    const { clock } = this.#options;
    for (const timer of [this.#stepTimer, this.#proofTimer, this.#crowdTimer])
      clock.clearTimeout(timer);
    this.#prover?.stop();
    this.#prover = undefined;
    this.#opening = false;
    this.#run?.shut();
    if (this.#openedAt !== undefined && this.#shown.is === "on") this.#options.turned(false);
    this.#openedAt = undefined;
    this.#reaches = undefined;
  }

  #shut(): void {
    this.#close();
    this.#run?.send({ kind: "shut" });
  }

  #heard(news: WayNews): void {
    switch (news.kind) {
      case "state":
        this.#state = news;
        return this.#follow(news);
      case "certificate":
        return this.#certificate();
      case "opened":
        return this.#opened(news);
      case "shut":
        return this.#wasShut(news);
      case "page":
        return this.#betterPage(news);
      case "serves":
        return this.#prover?.served(news);
      case "visited":
        return this.#prover?.visited(news);
      case "signed-out":
        if (this.#leaving) this.#left(news.told);
        else this.#halt({ is: "stopped", text: texts.signedOut });
        return;
    }
  }

  #follow({ state, link, name }: State): void {
    switch (state) {
      case "signed-out":
        this.#close();
        if (!this.#signingIn) return this.#halt({ is: "stopped", text: texts.signedOut });
        this.#run?.send({ kind: "sign-in" });
        return this.#show({ is: "busy", text: texts.asking });
      case "sign-in":
        this.#close();
        return this.#show(
          link ? { is: "step", text: texts.signIn, link } : { is: "busy", text: texts.asking },
        );
      case "approval":
        this.#close();
        return this.#show({ is: "step", text: texts.approval, ...(link && { link }) });
      case "starting":
        if (this.#openedAt === undefined) this.#show({ is: "busy", text: texts.connecting });
        return;
      case "running":
        this.#signingIn = false;
        if (name !== undefined) this.#named(name);
    }
  }

  /** The device is in the network under this name. */
  #named(name: string): void {
    const { store } = this.#options;
    const { choice } = store;
    if (choice.name !== name) {
      const wasNamed = choice.name !== null;
      const text =
        wasNamed || this.#shown.text === texts.otherName ? texts.otherName : texts.confirm;
      this.#close();
      if (wasNamed) store.change({ name: null });
      this.#show({ is: "step", text, confirm: name });
      if (wasNamed) this.#options.moved();
      return;
    }
    if (this.#openedAt !== undefined || this.#opening) return this.#options.changed();
    this.#open(choice.to as OutsideAudience, name);
  }

  #open(to: OutsideAudience, name: string): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#stepTimer);
    if (!this.#hasPage) return this.#show({ is: "busy", text: texts.noPage });
    this.#opening = true;
    if (this.#shown.is !== "step") this.#show({ is: "busy", text: texts.opening });
    this.#run?.send({ kind: "open", n: ++this.#opens, to, name });
  }

  #certificate(): void {
    if (!this.#opening || this.#shown.text === texts.certificate) return;
    if (this.#shown.text === texts.slowCertificate) return;
    this.#show({ is: "busy", text: texts.certificate });
    this.#stepTimer = this.#options.clock.setTimeout(
      () =>
        this.#show({
          is: "busy",
          text: texts.slowCertificate,
          link: "https://login.tailscale.com/admin/dns",
        }),
      slowCertificateMs,
    );
  }

  #opened({ n, to, name, port }: Extract<WayAnswer, { kind: "opened" }>): void {
    const { store, entrance, clock } = this.#options;
    const { choice } = store;
    if (!this.#opening || n !== this.#opens || to !== choice.to || name !== choice.name) return;
    clock.clearTimeout(this.#stepTimer);
    this.#opening = false;
    this.#openedAt = clock.now();
    if (this.#options.hooks && port !== webhookPort) return this.#failed("wrong");
    if (port !== choice.port) {
      store.change({ port });
      this.#options.moved();
    }
    this.#run?.prepare(entrance(to));
    this.#show({ is: "busy", text: texts.checking });
    this.#prove();
  }

  #wasShut({ n, why, link }: Extract<WayAnswer, { kind: "shut" }>): void {
    if (n !== this.#opens) return;
    const { text, link: page } = this.#shown;
    this.#close();
    const isBefore = why === "old" && this.#options.clock.now() < this.#built;
    const stop = isBefore ? texts.wrongClock : shutStops[why];
    if (stop) return this.#halt({ is: "stopped", text: stop });
    if (why === "failed") return this.#failed("wrong");
    const step =
      this.#options.hooks && why === "port"
        ? "Webhooks need port 8443. Check the Tailscale rules and whether guest links already use it."
        : shutSteps[why];
    if (!step) {
      if (this.#shown.is !== "step") this.#show({ is: "busy", text: texts.connecting });
      return this.#state?.state === "running" ? this.#lookLater() : undefined;
    }
    this.#show({ is: "step", text: step, ...(text === step && page ? { link: page } : { link }) });
    this.#lookLater();
  }

  #betterPage({ n, link }: Extract<WayAnswer, { kind: "page" }>): void {
    if (n === this.#opens && this.#shown.is === "step" && this.#shown.text === shutSteps.funnel)
      this.#show({ ...this.#shown, link });
  }

  #lookLater(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#stepTimer);
    this.#stepTimer = clock.setTimeout(() => {
      if (this.#state && this.#openedAt === undefined) this.#follow(this.#state);
    }, stepEveryMs);
  }

  #prove(): void {
    const { store, clock, expect } = this.#options;
    const { to, name, port } = store.choice;
    const run = this.#run;
    if (!run || name === null || !this.#hasPage) return;
    clock.clearTimeout(this.#proofTimer);
    this.#prover?.stop();
    this.#prover = new Prover(
      { to, name, port },
      {
        clock,
        send: (order) => run.send(order),
        expect,
        hooks: !!this.#options.hooks,
        isOpen: this.#shown.is === "on",
        done: (isRight) => (isRight ? this.#proven(run) : this.#failed("wrong")),
      },
    );
    this.#prover.start();
  }

  #proven(run: Port): void {
    const { clock } = this.#options;
    this.#proofTimer = clock.setTimeout(() => this.#prove(), proofEveryMs);
    if (this.#shown.is !== "on") {
      run.open();
      this.#options.takeTurnedAway();
      this.#watchCrowd();
      this.#show({ is: "on" });
      this.#options.turned(true);
    } else this.#options.changed();
    if (!this.#options.hooks && this.to === "anyone") void this.#reach(run);
  }

  async #reach(run: Port): Promise<void> {
    const { ask = askOutside, clock, expect } = this.#options;
    const { origin } = this;
    if (origin === undefined) return;
    const openedAt = this.#openedAt;
    const secret = newSecret();
    expect(secret);
    const reaches = await ask(origin, secret);
    if (this.#run !== run || this.#openedAt !== openedAt || openedAt === undefined) return;
    this.#reaches = reaches;
    this.#options.changed();
    if (reaches === false) {
      clock.clearTimeout(this.#stepTimer);
      this.#stepTimer = clock.setTimeout(() => void this.#reach(run), stepEveryMs);
    }
  }

  #watchCrowd(): void {
    const { clock, takeTurnedAway } = this.#options;
    this.#crowdTimer = clock.setTimeout(() => {
      const isCrowd = takeTurnedAway() >= crowdOfStrangers;
      const was = clock.now() < this.#crowdUntil;
      if (isCrowd) this.#crowdUntil = clock.now() + crowdStaysMs;
      if (isCrowd !== was) this.#options.changed();
      this.#watchCrowd();
    }, crowdLookMs);
  }
}
