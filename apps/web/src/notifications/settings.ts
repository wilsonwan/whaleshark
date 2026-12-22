import { readSavedSetting } from "../saved-settings/store";
import type { DesktopNotifications } from "./desktop";
import type { Kind, Setting } from "./display";

export function notificationChoices(): Record<Kind, Setting> {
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
