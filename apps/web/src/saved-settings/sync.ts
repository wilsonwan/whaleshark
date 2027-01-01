import {
  compareStamps,
  folderOrderFeature,
  hubDevicesFeature,
  computerOfSetting,
  isForEveryDevice,
  isLowest,
  isTooFarAhead,
  isUndated,
  maxSavedSettingsPut,
  newestSetting,
  savedSettingRefusals,
  savedSettingsFeature,
  sessionPinOrderFeature,
  splitServerSettingName,
  type SavedSetting,
  type SettingStamp,
} from "@whaleshark/protocol";
import type { DesktopServer, ServerEventMessage, ServerState } from "../desktop";
import { createMeetings, isUnmet, joinedWord } from "./first-meeting";
import { createJoined } from "./joined";
import { isDefault, ownKept, readable, type Kept } from "./kept";

/** A change waits this long for the next, so that a slider sends where it ends up. */
export const quietMs = 500;
const firstRetryMs = 5000;
const longestRetryMs = 10 * 60 * 1000;

/** How far the settings here and on one computer are the same. */
export type InStep =
  | { state: "in-step" | "off" | "exchanging" | "old-server" | "clock" }
  /** `last` is when they were the same, and absent when they never were. */
  | { state: "not-connected" | "failed"; last?: number }
  /** The computer has no room for some. */
  | { state: "refused"; settings: number }
  | { state: "hub-change"; message: string };

const lastKey = "whaleshark.settings-in-step";
const switchName = "sameEverywhere";

type Problem = "clock" | "failed" | undefined;

export function createSync(kept: Kept, storage: () => Storage) {
  const links = new Map<string, Link>();
  const listeners = new Set<() => void>();
  const joined = createJoined(kept, storage, () => kept.change(switchName, false));
  const meetings = createMeetings(kept, storage);
  const isOn = () => readable(switchName, kept.get(switchName)?.value) === true;
  const publish = () => {
    for (const listener of listeners) listener();
  };

  function lastTimes(): Record<string, number> {
    try {
      const stored: unknown = JSON.parse(storage().getItem(lastKey) ?? "{}");
      return Object.fromEntries(
        Object.entries(stored ?? {}).filter(
          (entry): entry is [string, number] => typeof entry[1] === "number",
        ),
      );
    } catch {
      return {};
    }
  }

  function saveLast(computer: string) {
    try {
      storage().setItem(lastKey, JSON.stringify({ ...lastTimes(), [computer]: kept.now() }));
    } catch {
      return;
    }
  }

  const isNewer = ({ name, value, stamp }: SavedSetting) =>
    newestSetting(kept.get(name), { value, stamp }, kept.now()) === "theirs";

  class Link {
    readonly #computer: string;
    readonly #server: DesktopServer;
    readonly #stops: (() => void)[];
    #connection: number | undefined;
    #shares = false;
    #hasDevices = false;
    #ordersSessions = false;
    #ordersFolders = false;
    #hubChange: string | undefined;
    /** Counts the exchanges begun, so that an answer to an earlier one is dropped. */
    #exchange = 0;
    #heard = false;
    /** The newest stamp the server is known to have, or was offered on this connection. */
    #has = new Map<string, SettingStamp>();
    #waiting = new Set<string>();
    #sending = false;
    #problem: Problem;
    #noRoom = new Set<string>();
    #timer: ReturnType<typeof setTimeout> | undefined;
    #retryMs = firstRetryMs;

    constructor(computer: string, server: DesktopServer) {
      this.#computer = computer;
      this.#server = server;
      let isStateSeen = false;
      this.#stops = [
        server.onStateChange((state) => {
          isStateSeen = true;
          this.#follow(state);
        }),
        server.onEvent((event) => this.#receive(event)),
      ];
      void server.getState().then((state) => {
        if (!isStateSeen) this.#follow(state);
      });
    }

    get inStep(): InStep {
      if (!isOn()) return { state: "off" };
      const last = lastTimes()[this.#computer];
      const since = last === undefined ? {} : { last };
      if (this.#connection === undefined) return { state: "not-connected", ...since };
      if (!this.#shares) return { state: "old-server" };
      if (this.#problem === "clock") return { state: "clock" };
      if (this.#problem === "failed") return { state: "failed", ...since };
      if (!this.#heard || this.#sending || this.#waiting.size) return { state: "exchanging" };
      if (this.#hubChange) return { state: "hub-change", message: this.#hubChange };
      return this.#noRoom.size
        ? { state: "refused", settings: this.#noRoom.size }
        : { state: "in-step" };
    }

    #follow(state: ServerState) {
      if (state.state !== "connected") {
        if (this.#connection === undefined) return;
        this.#leave();
        this.#connection = undefined;
      } else {
        if (state.connection === this.#connection) return;
        this.#leave();
        this.#connection = state.connection;
        this.#hasDevices = state.features.includes(hubDevicesFeature);
        this.#ordersSessions = state.features.includes(sessionPinOrderFeature);
        this.#ordersFolders = state.features.includes(folderOrderFeature);
        this.#shares = state.features.includes(savedSettingsFeature);
        this.#retryMs = firstRetryMs;
        this.start();
      }
      publish();
    }

    #leave() {
      if (this.inStep.state === "in-step") saveLast(this.#computer);
      this.pause();
    }

    pause() {
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#exchange++;
      this.#heard = false;
      this.#sending = false;
      this.#waiting.clear();
    }

    start() {
      this.pause();
      this.#has.clear();
      this.#noRoom.clear();
      this.#hubChange = undefined;
      this.#problem = undefined;
      if (this.#connection === undefined || !this.#shares || !isOn()) return;
      const exchange = this.#exchange;
      void this.#server.request("savedSettings.subscribe", {}).then((outcome) => {
        if (exchange !== this.#exchange) return;
        if (outcome.outcome !== "result") return this.#fail(outcome);
        if (outcome.connection !== this.#connection) return;
        this.#retryMs = firstRetryMs;
        const settings = outcome.result.settings.filter(({ name }) => this.#supports(name));
        this.#meet(settings);
        this.#hear(settings);
        this.#heard = true;
        for (const name of kept.names()) this.offer(name);
        this.#send();
      });
    }

    #fail(outcome: { outcome: "error" } | { outcome: "failure"; reason: string }) {
      this.pause();
      if (
        outcome.outcome === "failure" &&
        (outcome.reason === "connection_lost" || outcome.reason === "not_connected")
      )
        return;
      this.#problem = "failed";
      this.#timer = setTimeout(() => {
        this.start();
        publish();
      }, this.#retryMs);
      this.#retryMs = Math.min(2 * this.#retryMs, longestRetryMs);
      publish();
    }

    #supports(name: string) {
      if (name === "sidebar.sessionPinOrder") return this.#ordersSessions;
      return (
        this.#ordersFolders ||
        (name !== "sidebar.folderOrder" && name !== "sidebar.folderOrderMode")
      );
    }

    #receive(event: ServerEventMessage) {
      if (!isOn() || !this.#shares) return;
      if (event.kind === "invalid") {
        if (this.#connection !== undefined) this.start();
      } else if (event.name === "savedSettings.changed" && event.connection === this.#connection)
        this.#hear(event.data.settings.filter(({ name }) => this.#supports(name)));
    }

    /** Joins what the computer has from before it met any other with what the others have. */
    #meet(settings: readonly SavedSetting[]) {
      const isFirst = lastTimes()[this.#computer] === undefined && isUnmet(settings);
      const isMet = ({ name, stamp }: SavedSetting) =>
        isFirst || isLowest(stamp) || (isUndated(stamp) && isUndated(kept.get(name)?.stamp));
      meetings.note(this.#computer, settings, isMet, isNewer);
      for (const setting of settings) {
        const { name, value } = setting;
        const mine = kept.get(name);
        if (!mine || !isMet(setting)) continue;
        const [winner, other] = isNewer(setting) ? [value, mine.value] : [mine.value, value];
        const word = joinedWord(name, winner, other);
        if (word !== undefined) kept.change(name, word);
      }
    }

    #known(name: string) {
      const stamp = this.#has.get(name);
      return stamp && !isTooFarAhead(stamp, kept.now()) ? stamp : undefined;
    }

    #hear(settings: readonly SavedSetting[]) {
      const isJoining = lastTimes()[this.#computer] === undefined;
      for (const { name, value, stamp } of settings) {
        if (isTooFarAhead(stamp, kept.now())) {
          this.#problem = "clock";
          continue;
        }
        const known = this.#known(name);
        if (!known || compareStamps(stamp, known) > 0) this.#has.set(name, stamp);
        if (!isForEveryDevice(name, value)) continue;
        if (!isNewer({ name, value, stamp })) continue;
        const isOfServer = splitServerSettingName(name) !== undefined;
        const isChoice = !isOfServer && computerOfSetting(name) === undefined;
        if (isJoining && isChoice) joined.takes(name, { value, stamp });
        kept.write(name, value, isOfServer && isLowest(stamp) ? kept.firstMet() : stamp);
      }
      if (isJoining) joined.finish();
    }

    /** Lets a setting go out with the next message when the server does not have it as it is here. */
    offer(name: string) {
      if (!this.#heard || !this.#supports(name)) return;
      const mine = kept.get(name);
      if (!mine || !isForEveryDevice(name, mine.value)) return;
      const has = this.#known(name);
      if (!mine.stamp || isTooFarAhead(mine.stamp, kept.now())) {
        if (!has && (mine.stamp || !isDefault(name, mine.value)))
          kept.write(name, mine.value, kept.lowest());
      } else if (!has || compareStamps(mine.stamp, has) > 0) this.#waiting.add(name);
    }

    sendSoon() {
      if (!this.#waiting.size) return;
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.#send(), quietMs);
      publish();
    }

    #send() {
      clearTimeout(this.#timer);
      this.#timer = undefined;
      if (this.#sending) return;
      const settings = this.#takeWaiting();
      if (!settings.length) {
        if (this.inStep.state === "in-step") saveLast(this.#computer);
        publish();
        return;
      }
      this.#sending = true;
      publish();
      const exchange = this.#exchange;
      void this.#server.request("savedSettings.put", { settings }).then((outcome) => {
        if (exchange !== this.#exchange) return;
        this.#sending = false;
        if (outcome.outcome !== "result") return this.#fail(outcome);
        for (const { name } of settings) {
          this.#noRoom.delete(name);
          if (name === "hub.computer") this.#hubChange = undefined;
        }
        for (const { name, reason } of outcome.result.refused) {
          if (reason === savedSettingRefusals.ahead) this.#problem = "clock";
          else if (
            this.#hasDevices &&
            name === "hub.computer" &&
            !Object.values(savedSettingRefusals).some((value) => value === reason)
          )
            this.#hubChange = reason;
          else if (reason !== savedSettingRefusals.older) this.#noRoom.add(name);
        }
        this.#send();
      });
    }

    retryHub() {
      if (!this.#hubChange || !this.#heard) return;
      this.#has.delete("hub.computer");
      this.offer("hub.computer");
      this.#send();
    }

    #takeWaiting(): SavedSetting[] {
      const settings: SavedSetting[] = [];
      for (const name of this.#waiting) {
        if (settings.length === maxSavedSettingsPut) break;
        this.#waiting.delete(name);
        const { value, stamp } = kept.get(name) ?? {};
        if (stamp === undefined || !isForEveryDevice(name, value)) continue;
        this.#has.set(name, stamp);
        settings.push({ name, value, stamp });
      }
      return settings;
    }

    close() {
      if (this.#heard && !this.#sending && this.#waiting.size)
        void this.#server.request("savedSettings.put", { settings: this.#takeWaiting() });
      this.#leave();
      for (const stop of this.#stops) stop();
    }
  }

  kept.onChange((name) => {
    if (name === switchName) {
      for (const link of links.values()) link.start();
      publish();
    } else if (isOn())
      for (const link of links.values()) {
        link.offer(name);
        link.sendSoon();
      }
  });

  return {
    joined,
    meetings,

    /** Keeps the settings here and on a computer the same while it is connected. Returns a stop. */
    follow: (computer: string, server: DesktopServer) => {
      links.get(computer)?.close();
      const link = new Link(computer, server);
      links.set(computer, link);
      return () => {
        link.close();
        if (links.get(computer) === link) links.delete(computer);
        publish();
      };
    },

    retryHub: (computer: string) => links.get(computer)?.retryHub(),

    inStep(computer: string): InStep {
      const link = links.get(computer);
      if (link) return link.inStep;
      if (!isOn()) return { state: "off" };
      const last = lastTimes()[computer];
      return { state: "not-connected", ...(last !== undefined && { last }) };
    },

    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Leaves every computer. */
    reset: () => {
      for (const link of links.values()) link.close();
      links.clear();
      joined.reset();
    },
  };
}

/** The settings of this window, and the computers it shares them with. */
export const ownSync = createSync(ownKept, () => localStorage);

globalThis.addEventListener?.("storage", ({ key }) => {
  ownSync.joined.changedElsewhere(key);
  ownSync.meetings.changedElsewhere(key);
});
