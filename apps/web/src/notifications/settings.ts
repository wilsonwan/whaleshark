import { savedSettings } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import {
  readSavedSetting,
  useSavedSetting,
  watchSavedSettings,
  writeSavedSetting,
} from "../saved-settings/store";
import type { DesktopNotifications } from "../desktop";
import type { Kind, Setting } from "./display";

const everyKindOff: Record<Kind, Setting> = {
  approval: "off",
  question: "off",
  finished: "off",
  failed: "off",
  automation: "off",
};

/** What each kind does now: nothing while all notifications are turned off. */
export function notificationChoices(): Record<Kind, Setting> {
  if (!readSavedSetting("notify.on")) return everyKindOff;
  return {
    approval: readSavedSetting("notify.approval"),
    question: readSavedSetting("notify.question"),
    finished: readSavedSetting("notify.finished"),
    failed: readSavedSetting("notify.failed"),
    automation: readSavedSetting("notify.automation"),
  };
}

function createSupport() {
  let state = { supported: false, badgeSupported: false };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    report(change: Partial<typeof state>) {
      state = { ...state, ...change };
      for (const listener of listeners) listener();
    },
  };
}

const support = new WeakMap<DesktopNotifications, ReturnType<typeof createSupport>>();

/** What the desktop was found to support, the same for each caller with the same desktop. */
export function notificationSupport(desktop: DesktopNotifications | undefined) {
  if (!desktop) return createSupport();
  let store = support.get(desktop);
  if (!store) {
    store = createSupport();
    support.set(desktop, store);
  }
  return store;
}

export function sendTestNotification(desktop: DesktopNotifications | undefined) {
  void desktop?.show({
    key: "test",
    title: "Whaleshark",
    body: "Notifications are working",
    silent: false,
    urgency: "normal",
  });
}

const kindNames = [
  "notify.approval",
  "notify.question",
  "notify.finished",
  "notify.failed",
  "notify.automation",
] as const;
const watchKinds = (listener: () => void) => watchSavedSettings(kindNames, listener);
const anyKindOn = () => kindNames.some((name) => readSavedSetting(name) !== "off");

/**
 * Whether notifications are on, and a function that turns all of them on or off. Each kind keeps
 * its own choice meanwhile. Turned on while every kind is off, each gets its default.
 */
export function useAlertsOn() {
  const [on, setOn] = useSavedSetting("notify.on");
  const anyKind = useSyncExternalStore(watchKinds, anyKindOn);
  function turn(next: boolean) {
    if (next && !anyKind)
      for (const name of kindNames) writeSavedSetting(name, savedSettings[name].initial);
    setOn(next);
  }
  return [on && anyKind, turn] as const;
}
