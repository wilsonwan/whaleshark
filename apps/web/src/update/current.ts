import { useSyncExternalStore } from "react";
import type { Activity, DesktopUpdate, UpdateState } from "./desktop";

let restarting = false;
let desktop: DesktopUpdate | undefined;
let current: UpdateState | undefined;
const listeners = new Set<() => void>();
const counts = { dictation: 0, upload: 0 };

function notify() {
  for (const listener of listeners) listener();
}

export function observe(update?: DesktopUpdate) {
  if (!update) return;
  desktop = update;
  let active = true;
  function accept(state?: UpdateState) {
    if (!active || !state || (current && state.revision <= current.revision)) return;
    current = state;
    notify();
  }
  const off = update.onChange(accept);
  void update.state().then(accept);
  return () => {
    active = false;
    off();
    desktop = undefined;
    current = undefined;
    notify();
  };
}

export function setRestarting(value: boolean) {
  restarting = value;
}

export function begin(kind: Activity) {
  if (restarting && kind === "dictation") return;
  if (!counts[kind] && desktop && !desktop.busy(kind, true)) return;
  counts[kind]++;
  return () => {
    if (--counts[kind] === 0) desktop?.busy(kind, false);
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getUpdate() {
  return current;
}

export function useUpdate() {
  return useSyncExternalStore(subscribe, getUpdate);
}

export function canCheck(state = current) {
  return state?.kind === "idle" || state?.kind === "failed" || state?.kind === "available";
}

export function check() {
  if (canCheck()) desktop?.check();
}

export function downloadAction(state = current) {
  if (!canCheck(state) || !state?.canDownload || !state.version || !state.offerId) return;
  const { version, offerId } = state;
  const update = desktop;
  return () => update?.download(version, offerId);
}
