import type { DesktopNotifications } from "./desktop";
import { defaults, type Kind, type Setting } from "./display";

const storageKey = "whaleshark.notifications";
const initial = { ...defaults, badge: true };
type Preferences = typeof initial;

function load(): Preferences {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw || raw.length > 1024) return initial;
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (value?.version !== 1) return initial;
    const choice = (kind: Kind): Setting => {
      const setting = value[kind];
      return setting === "sound" ||
        setting === "quiet" ||
        setting === "quiet-away" ||
        setting === "off"
        ? setting
        : defaults[kind];
    };
    return {
      approval: choice("approval"),
      question: choice("question"),
      finished: choice("finished"),
      failed: choice("failed"),
      automation: choice("automation"),
      badge: typeof value.badge === "boolean" ? value.badge : initial.badge,
    };
  } catch {
    return initial;
  }
}

function createSettings() {
  let state = { preferences: load(), supported: false, badgeSupported: false };
  const listeners = new Set<() => void>();
  function update(change: Partial<typeof state>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }
  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reportSupport(change: { supported?: boolean; badgeSupported?: boolean }) {
      update(change);
    },
    change(change: Partial<Preferences>) {
      const preferences = { ...state.preferences, ...change };
      update({ preferences });
      try {
        localStorage.setItem(storageKey, JSON.stringify({ version: 1, ...preferences }));
      } catch {
        return;
      }
    },
  };
}

const settings = new WeakMap<DesktopNotifications, ReturnType<typeof createSettings>>();

export function notificationSettings(desktop: DesktopNotifications | undefined) {
  if (!desktop) return createSettings();
  let store = settings.get(desktop);
  if (!store) {
    store = createSettings();
    settings.set(desktop, store);
  }
  return store;
}
