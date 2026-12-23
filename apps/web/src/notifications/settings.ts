import { savedSettings } from "@whaleshark/protocol";
import { useState } from "react";
import { readSavedSetting, useSavedSetting } from "../saved-settings/store";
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

export function sendTestNotification(desktop: DesktopNotifications | undefined) {
  void desktop?.show({
    key: "test",
    title: "Whaleshark",
    body: "Notifications are working",
    silent: false,
    urgency: "normal",
  });
}

/**
 * Whether any kind of notification is on, and a function that turns all of them on or off. Turned
 * on again, each kind gets back what it had while the caller was shown, or else its default.
 */
export function useAlertsOn() {
  const [approval, setApproval] = useSavedSetting("notify.approval");
  const [question, setQuestion] = useSavedSetting("notify.question");
  const [finished, setFinished] = useSavedSetting("notify.finished");
  const [failed, setFailed] = useSavedSetting("notify.failed");
  const [automation, setAutomation] = useSavedSetting("notify.automation");
  const [before, setBefore] = useState<Record<Kind, Setting> | null>(null);
  const now = { approval, question, finished, failed, automation };
  const on = Object.values(now).some((alert) => alert !== "off");
  function turn(next: boolean) {
    if (!next) setBefore(now);
    const choose = (kind: Kind): Setting =>
      next ? (before?.[kind] ?? savedSettings[`notify.${kind}`].initial) : "off";
    setApproval(choose("approval"));
    setQuestion(choose("question"));
    setFinished(choose("finished"));
    setFailed(choose("failed"));
    setAutomation(choose("automation"));
  }
  return [on, turn] as const;
}
